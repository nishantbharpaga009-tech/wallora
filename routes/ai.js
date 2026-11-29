
const express = require("express");
const OpenAI = require("openai");
const { toFile } = require("openai");
const { randomUUID } = require("crypto");
const rateLimit = require("express-rate-limit");

const { pool } = require("../config/database");

const {
    uploadImage,
    deleteImage
} = require("../config/cloudinary");

const { requireAuth } = require("../middleware/auth");

const router = express.Router();

// ==========================================
// OPENAI CONFIGURATION
// ==========================================

const openai = process.env.OPENAI_API_KEY
    ? new OpenAI({
        apiKey: process.env.OPENAI_API_KEY,
        maxRetries: 0,
        timeout: 120000
    })
    : null;

const MODEL =
    process.env.OPENAI_IMAGE_MODEL || "gpt-image-2";

const aiEnabled =
    process.env.ENABLE_AI === "true" && !!openai;

// ==========================================
// TEMPORARY AI RESULTS
// ==========================================

const results = new Map();

const RESULT_LIFETIME = 30 * 60 * 1000;

const MAX_IMAGE_SIZE = 10 * 1024 * 1024;

const MAX_RESULTS = 5;

let generationRunning = false;

function cleanExpiredResults() {

    for (const [id, result] of results) {

        if (
            !result.publishing &&
            Date.now() > result.expiresAt
        ) {
            results.delete(id);
        }
    }
}

setInterval(
    cleanExpiredResults,
    60 * 1000
).unref();

// ==========================================
// AI RATE LIMIT
// ==========================================

const aiLimiter = rateLimit({
    windowMs: 60 * 60 * 1000,
    max: 5,

    message: {
        error: "AI usage limit reached. Try again later."
    }
});

// ==========================================
// AI ACCESS CONTROL
// ==========================================

function requireAI(req, res, next) {

    if (req.user.is_guest) {

        return res.status(403).json({
            error: "AI Studio requires a registered account."
        });
    }

    if (!aiEnabled) {

        return res.status(503).json({
            error: "AI Studio is currently unavailable."
        });
    }

    // Restrict paid AI usage during development.

    if (req.user.role !== "admin") {

        return res.status(403).json({
            error: "AI Studio is currently restricted to administrators."
        });
    }

    next();
}

// ==========================================
// IMAGE TYPE DETECTION
// ==========================================

function detectImageType(buffer) {

    if (!buffer || buffer.length < 12) {
        return null;
    }

    if (
        buffer.subarray(0, 8).equals(
            Buffer.from([
                137, 80, 78, 71,
                13, 10, 26, 10
            ])
        )
    ) {
        return {
            mime: "image/png",
            extension: "png"
        };
    }

    if (
        buffer[0] === 0xFF &&
        buffer[1] === 0xD8 &&
        buffer[2] === 0xFF
    ) {
        return {
            mime: "image/jpeg",
            extension: "jpg"
        };
    }

    if (
        buffer.toString("ascii", 0, 4) === "RIFF" &&
        buffer.toString("ascii", 8, 12) === "WEBP"
    ) {
        return {
            mime: "image/webp",
            extension: "webp"
        };
    }

    return null;
}

// ==========================================
// VALIDATE PROMPT
// ==========================================

function validPrompt(prompt) {

    return (
        typeof prompt === "string" &&
        prompt.trim().length > 0 &&
        prompt.length <= 2000
    );
}

// ==========================================
// STORE TEMPORARY RESULT
// ==========================================

function storeResult(userId, response) {

    cleanExpiredResults();

    const base64 = response.data?.[0]?.b64_json;

    if (!base64) {

        throw new Error("No image returned by OpenAI.");
    }

    const buffer = Buffer.from(base64, "base64");

    if (buffer.length > MAX_IMAGE_SIZE) {

        throw new Error("Generated image is too large.");
    }

    const imageType = detectImageType(buffer);

    if (!imageType) {

        throw new Error("Unsupported image format.");
    }

    const id = randomUUID();

    results.set(id, {
        userId: String(userId),
        buffer,
        imageType,
        expiresAt: Date.now() + RESULT_LIFETIME,
        publishing: false
    });

    return {
        result_id: id,
        image_url: `/api/ai/preview/${id}`,
        expires_in: 1800
    };
}

// ==========================================
// GET OWN AI RESULT
// ==========================================

function getResult(req, id) {

    cleanExpiredResults();

    const result = results.get(id);

    if (
        !result ||
        result.userId !== String(req.user.id)
    ) {
        return null;
    }

    return result;
}

// ==========================================
// SECURE CLOUDINARY IMAGE DOWNLOAD
// ==========================================

async function getWallpaperImage(wallpaperId) {

    if (
        !/^[1-9]\d*$/.test(String(wallpaperId)) ||
        !Number.isSafeInteger(Number(wallpaperId)) ||
        Number(wallpaperId) > 2147483647
    ) {

        throw new Error("Invalid wallpaper ID.");
    }

    const [wallpapers] = await pool.query(
        `SELECT image_url, cloudinary_public_id
         FROM wallpapers
         WHERE id = ?`,

        [wallpaperId]
    );

    const wallpaper = wallpapers[0];

    if (!wallpaper) {

        throw new Error("Wallpaper not found.");
    }

    if (!wallpaper.cloudinary_public_id) {

        throw new Error(
            "This wallpaper has not been migrated to Cloudinary."
        );
    }

    const url = new URL(wallpaper.image_url);

    const expectedPath =
        `/${process.env.CLOUDINARY_CLOUD_NAME}/image/upload/`;

    if (
        url.protocol !== "https:" ||
        url.hostname !== "res.cloudinary.com" ||
        url.port ||
        url.username ||
        url.password ||
        !url.pathname.startsWith(expectedPath)
    ) {

        throw new Error("Invalid wallpaper URL.");
    }

    const response = await fetch(url, {
        redirect: "error",
        signal: AbortSignal.timeout(20000)
    });

    if (!response.ok || !response.body) {

        throw new Error("Could not download wallpaper.");
    }

    const reader = response.body.getReader();

    const chunks = [];

    let size = 0;

    try {

        while (true) {

            const { done, value } = await reader.read();

            if (done) break;

            size += value.length;

            if (size > MAX_IMAGE_SIZE) {

                await reader.cancel();

                throw new Error("Wallpaper exceeds the size limit.");
            }

            chunks.push(Buffer.from(value));
        }

    } finally {

        reader.releaseLock();
    }

    return Buffer.concat(chunks);
}

// ==========================================
// AI STATUS
// ==========================================

router.get("/status", requireAuth, (req, res) => {

    res.set("Cache-Control", "no-store");

    res.json({
        enabled: aiEnabled,
        available:
            aiEnabled &&
            !req.user.is_guest &&
            req.user.role === "admin"
    });
});

// ==========================================
// GENERATE AI WALLPAPER
// ==========================================

router.post(
    "/generate",
    requireAuth,
    requireAI,
    aiLimiter,

    async (req, res) => {

        const { prompt } = req.body;

        if (!validPrompt(prompt)) {

            return res.status(400).json({
                error: "Enter a valid prompt."
            });
        }

        cleanExpiredResults();

        if (
            generationRunning ||
            results.size >= MAX_RESULTS
        ) {

            return res.status(429).json({
                error: "AI Studio is busy. Please try again later."
            });
        }

        generationRunning = true;

        try {

            console.log("Generating AI wallpaper...");

            const response = await openai.images.generate({

                model: MODEL,

                prompt: `
                    Create a premium high-quality wallpaper.

                    User request:
                    ${prompt}

                    Use professional composition,
                    cinematic lighting, rich details
                    and excellent visual quality.

                    Make it suitable for a phone
                    or desktop background.

                    Avoid unnecessary text.
                `
            });

            const result = storeResult(
                req.user.id,
                response
            );

            res.json({
                message: "Wallpaper generated successfully.",
                ...result
            });

        } catch (error) {

            console.error(
                "AI generation error:",
                error.status || error.message
            );

            res.status(500).json({
                error: "AI generation failed. Check API availability and credits."
            });

        } finally {

            generationRunning = false;
        }
    }
);

// ==========================================
// EDIT EXISTING WALLPAPER
// ==========================================

router.post(
    "/edit",
    requireAuth,
    requireAI,
    aiLimiter,

    async (req, res) => {

        const {
            wallpaper_id,
            prompt
        } = req.body;

        if (
            !wallpaper_id ||
            !validPrompt(prompt)
        ) {

            return res.status(400).json({
                error: "Wallpaper and editing prompt are required."
            });
        }

        cleanExpiredResults();

        if (
            generationRunning ||
            results.size >= MAX_RESULTS
        ) {

            return res.status(429).json({
                error: "AI Studio is busy. Please try again later."
            });
        }

        generationRunning = true;

        try {

            const buffer = await getWallpaperImage(
                wallpaper_id
            );

            const imageType = detectImageType(buffer);

            if (!imageType) {

                throw new Error("Unsupported image format.");
            }

            const imageFile = await toFile(
                buffer,
                `wallora-input.${imageType.extension}`,
                {
                    type: imageType.mime
                }
            );

            const response = await openai.images.edit({

                model: MODEL,

                image: imageFile,

                prompt: `
                    Edit this wallpaper according
                    to the user's request.

                    User request:
                    ${prompt}

                    Preserve the original composition
                    and subject unless the user
                    requests otherwise.

                    Maintain premium visual quality.

                    Do not add unnecessary text.
                `
            });

            const result = storeResult(
                req.user.id,
                response
            );

            res.json({
                message: "Wallpaper edited successfully.",
                ...result
            });

        } catch (error) {

            console.error(
                "AI editing error:",
                error.status || error.message
            );

            res.status(500).json({
                error: "AI image editing failed."
            });

        } finally {

            generationRunning = false;
        }
    }
);

// ==========================================
// PREVIEW OR DOWNLOAD AI RESULT
// ==========================================

router.get(
    "/preview/:id",
    requireAuth,

    (req, res) => {

        const result = getResult(
            req,
            req.params.id
        );

        if (!result) {

            return res.status(404).json({
                error: "AI result expired or not found."
            });
        }

        res.set({
            "Cache-Control": "private, no-store",
            "Content-Type": result.imageType.mime
        });

        if (req.query.download === "1") {

            res.attachment(
                `wallora-ai.${result.imageType.extension}`
            );
        }

        res.send(result.buffer);
    }
);

// ==========================================
// PUBLISH AI WALLPAPER
// ==========================================

router.post(
    "/publish",
    requireAuth,
    requireAI,

    async (req, res) => {

        const {
            result_id,
            title,
            category
        } = req.body;

        if (
            typeof result_id !== "string" ||
            typeof title !== "string" ||
            !title.trim() ||
            title.trim().length > 255 ||
            typeof category !== "string" ||
            !category.trim() ||
            category.trim().length > 100
        ) {

            return res.status(400).json({
                error: "Enter valid wallpaper details."
            });
        }

        const result = getResult(req, result_id);

        if (!result) {

            return res.status(404).json({
                error: "AI result expired or not found."
            });
        }

        if (result.publishing) {

            return res.status(409).json({
                error: "Wallpaper is already being published."
            });
        }

        result.publishing = true;

        let uploadedImage;

        let committed = false;

        try {

            uploadedImage = await uploadImage(
                result.buffer,
                "wallora/ai-wallpapers"
            );

            const [saved] = await pool.query(
                `INSERT INTO wallpapers
                (
                    title,
                    category,
                    image_url,
                    user_id,
                    cloudinary_public_id,
                    is_ai_generated
                )
                VALUES (?, ?, ?, ?, ?, TRUE)`,

                [
                    title.trim(),
                    category.trim(),
                    uploadedImage.secure_url,
                    req.user.id,
                    uploadedImage.public_id
                ]
            );

            committed = true;

            results.delete(result_id);

            res.status(201).json({

                message: "AI wallpaper published successfully.",

                id: saved.insertId,

                image_url: uploadedImage.secure_url,

                creator_username: req.user.username,

                is_ai_generated: true
            });

        } catch (error) {

            if (uploadedImage && !committed) {

                await deleteImage(
                    uploadedImage.public_id
                ).catch(console.error);
            }

            console.error(
                "AI publishing error:",
                error.code || error.message
            );

            res.status(500).json({
                error: "Failed to publish AI wallpaper."
            });

        } finally {

            result.publishing = false;
        }
    }
);

// ==========================================
// DISCARD AI RESULT
// ==========================================

router.delete(
    "/result/:id",
    requireAuth,

    (req, res) => {

        const result = getResult(req, req.params.id);

        if (!result) {

            return res.status(404).json({
                error: "AI result not found."
            });
        }

        if (result.publishing) {

            return res.status(409).json({
                error: "Wallpaper is being published."
            });
        }

        results.delete(req.params.id);

        res.json({
            message: "AI result discarded."
        });
    }
);

module.exports = router;
