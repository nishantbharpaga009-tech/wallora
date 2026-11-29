
const express = require("express");
const multer = require("multer");
const rateLimit = require("express-rate-limit");

const { pool } = require("../config/database");

const {
    uploadImage,
    deleteImage
} = require("../config/cloudinary");

const { requireAuth } = require("../middleware/auth");

const router = express.Router();

// ==========================================
// UPLOAD RATE LIMIT
// ==========================================

const uploadLimiter = rateLimit({
    windowMs: 60 * 60 * 1000,
    max: 20,
    message: {
        error: "Upload limit reached. Try again later."
    }
});

// ==========================================
// REGISTERED ACCOUNT CHECK
// ==========================================

function requireRegistered(req, res, next) {

    if (req.user.is_guest) {

        return res.status(403).json({
            error: "Upgrade your guest account to upload wallpapers."
        });
    }

    next();
}

// ==========================================
// IMAGE UPLOAD CONFIGURATION
// ==========================================

const upload = multer({

    storage: multer.memoryStorage(),

    limits: {
        fileSize: 10 * 1024 * 1024,
        files: 1
    },

    fileFilter: (req, file, cb) => {

        const allowedTypes = [
            "image/jpeg",
            "image/png",
            "image/webp"
        ];

        if (allowedTypes.includes(file.mimetype)) {
            cb(null, true);
        } else {
            cb(new Error(
                "Only JPG, PNG and WEBP images are allowed."
            ));
        }
    }
});

// ==========================================
// IMAGE VALIDATION
// ==========================================

function isValidImage(buffer) {

    if (!buffer || buffer.length < 12) {
        return false;
    }

    const isPNG = buffer.subarray(0, 8).equals(
        Buffer.from([
            137, 80, 78, 71,
            13, 10, 26, 10
        ])
    );

    const isJPEG =
        buffer[0] === 0xFF &&
        buffer[1] === 0xD8 &&
        buffer[2] === 0xFF;

    const isWEBP =
        buffer.toString("ascii", 0, 4) === "RIFF" &&
        buffer.toString("ascii", 8, 12) === "WEBP";

    return isPNG || isJPEG || isWEBP;
}

// ==========================================
// VALIDATE WALLPAPER ID
// ==========================================

function validId(id) {

    const value = Number(id);

    return (
        /^[1-9]\d*$/.test(String(id)) &&
        Number.isSafeInteger(value) &&
        value <= 2147483647
    );
}

// ==========================================
// WALLPAPER OWNERSHIP
// ==========================================

function canManage(user, wallpaper) {

    return (
        String(user.id) === String(wallpaper.user_id) ||
        user.role === "admin"
    );
}

// ==========================================
// GET ALL WALLPAPERS
// ==========================================

router.get("/", async (req, res) => {

    try {

        const search =
            String(req.query.search || "").trim().slice(0, 100);

        const category =
            String(req.query.category || "").trim().slice(0, 100);

        const sort =
            String(req.query.sort || "latest");

        const limit = Math.min(
            100,
            Math.max(1, parseInt(req.query.limit, 10) || 30)
        );

        const offset = Math.max(
            0,
            Math.min(
                100000,
                parseInt(req.query.offset, 10) || 0
            )
        );

        let sql = `
            SELECT
                w.id,
                w.title,
                w.category,
                w.image_url,
                w.downloads,
                w.created_at,
                w.user_id,
                w.is_ai_generated,

                u.username AS creator_username,
                u.display_name AS creator_name,
                u.avatar_url AS creator_avatar,

                (
                    SELECT COUNT(*)
                    FROM likes
                    WHERE wallpaper_id = w.id
                ) AS likes_count,

                (
                    SELECT COUNT(*)
                    FROM pinned_wallpapers
                    WHERE wallpaper_id = w.id
                ) AS pins_count

            FROM wallpapers w

            LEFT JOIN users u
                ON w.user_id = u.id

            WHERE 1 = 1
        `;

        const params = [];

        if (search) {

            sql += `
                AND (
                    w.title LIKE ?
                    OR w.category LIKE ?
                    OR u.username LIKE ?
                )
            `;

            const keyword = `%${search}%`;

            params.push(
                keyword,
                keyword,
                keyword
            );
        }

        if (
            category &&
            category.toLowerCase() !== "all"
        ) {

            sql += " AND w.category = ?";

            params.push(category);
        }

        if (sort === "popular") {

            sql += `
                ORDER BY
                    likes_count DESC,
                    w.downloads DESC,
                    w.id DESC
            `;

        } else if (sort === "downloads") {

            sql += `
                ORDER BY
                    w.downloads DESC,
                    w.id DESC
            `;

        } else {

            sql += " ORDER BY w.id DESC";
        }

        sql += " LIMIT ? OFFSET ?";

        params.push(limit, offset);

        const [wallpapers] = await pool.query(
            sql,
            params
        );

        res.json(wallpapers);

    } catch (error) {

        console.error(
            "Wallpaper feed error:",
            error.code
        );

        res.status(500).json({
            error: "Failed to load wallpapers."
        });
    }
});

// ==========================================
// GET AVAILABLE CATEGORIES
// ==========================================

router.get("/categories", async (req, res) => {

    try {

        const [categories] = await pool.query(`
            SELECT
                category,
                COUNT(*) AS wallpaper_count
            FROM wallpapers
            WHERE category IS NOT NULL
                AND category != ''
            GROUP BY category
            ORDER BY wallpaper_count DESC
        `);

        res.json(categories);

    } catch (error) {

        res.status(500).json({
            error: "Failed to load categories."
        });
    }
});

// ==========================================
// UPLOAD NEW WALLPAPER
// ==========================================

router.post(
    "/",
    requireAuth,
    requireRegistered,
    uploadLimiter,
    upload.single("image"),

    async (req, res) => {

        let uploadedImage;
        let committed = false;

        try {

            const { title, category } = req.body;

            if (
                typeof title !== "string" ||
                !title.trim() ||
                title.trim().length > 255
            ) {

                return res.status(400).json({
                    error: "Enter a valid wallpaper title."
                });
            }

            if (
                typeof category !== "string" ||
                !category.trim() ||
                category.trim().length > 100
            ) {

                return res.status(400).json({
                    error: "Select a valid category."
                });
            }

            if (!req.file) {

                return res.status(400).json({
                    error: "Select a wallpaper."
                });
            }

            if (!isValidImage(req.file.buffer)) {

                return res.status(400).json({
                    error: "Invalid image format."
                });
            }

            console.log("Uploading wallpaper to Cloudinary...");

            uploadedImage = await uploadImage(
                req.file.buffer,
                "wallora/wallpapers"
            );

            const [result] = await pool.query(
                `INSERT INTO wallpapers
                (
                    title,
                    category,
                    image_url,
                    user_id,
                    cloudinary_public_id,
                    is_ai_generated
                )
                VALUES (?, ?, ?, ?, ?, FALSE)`,

                [
                    title.trim(),
                    category.trim(),
                    uploadedImage.secure_url,
                    req.user.id,
                    uploadedImage.public_id
                ]
            );

            committed = true;

            res.status(201).json({
                message: "Wallpaper uploaded successfully.",
                id: result.insertId,
                title: title.trim(),
                category: category.trim(),
                image_url: uploadedImage.secure_url,
                creator_username: req.user.username
            });

        } catch (error) {

            if (uploadedImage && !committed) {

                await deleteImage(
                    uploadedImage.public_id
                ).catch(console.error);
            }

            console.error(
                "Wallpaper upload error:",
                error.code || error.message
            );

            res.status(500).json({
                error: "Failed to upload wallpaper."
            });
        }
    }
);

// ==========================================
// GET INDIVIDUAL WALLPAPER
// ==========================================

router.get("/:id", async (req, res) => {

    try {

        if (!validId(req.params.id)) {

            return res.status(400).json({
                error: "Invalid wallpaper ID."
            });
        }

        const [wallpapers] = await pool.query(
            `SELECT
                w.id,
                w.title,
                w.category,
                w.image_url,
                w.downloads,
                w.created_at,
                w.user_id,
                w.is_ai_generated,

                u.username AS creator_username,
                u.display_name AS creator_name,
                u.avatar_url AS creator_avatar,

                (
                    SELECT COUNT(*)
                    FROM likes
                    WHERE wallpaper_id = w.id
                ) AS likes_count,

                (
                    SELECT COUNT(*)
                    FROM pinned_wallpapers
                    WHERE wallpaper_id = w.id
                ) AS pins_count

             FROM wallpapers w

             LEFT JOIN users u
                ON w.user_id = u.id

             WHERE w.id = ?`,

            [req.params.id]
        );

        if (!wallpapers.length) {

            return res.status(404).json({
                error: "Wallpaper not found."
            });
        }

        res.json(wallpapers[0]);

    } catch (error) {

        res.status(500).json({
            error: "Failed to load wallpaper."
        });
    }
});

// ==========================================
// EDIT PERSONAL WALLPAPER
// ==========================================

router.put(
    "/:id",
    requireAuth,

    async (req, res) => {

        try {

            if (!validId(req.params.id)) {

                return res.status(400).json({
                    error: "Invalid wallpaper ID."
                });
            }

            const { title, category } = req.body;

            if (
                typeof title !== "string" ||
                !title.trim() ||
                title.trim().length > 255 ||
                typeof category !== "string" ||
                !category.trim() ||
                category.trim().length > 100
            ) {

                return res.status(400).json({
                    error: "Enter a valid title and category."
                });
            }

            const [wallpapers] = await pool.query(
                `SELECT id, user_id
                 FROM wallpapers
                 WHERE id = ?`,

                [req.params.id]
            );

            if (!wallpapers.length) {

                return res.status(404).json({
                    error: "Wallpaper not found."
                });
            }

            if (!canManage(req.user, wallpapers[0])) {

                return res.status(403).json({
                    error: "You cannot edit this wallpaper."
                });
            }

            await pool.query(
                `UPDATE wallpapers SET
                    title = ?,
                    category = ?
                 WHERE id = ?`,

                [
                    title.trim(),
                    category.trim(),
                    req.params.id
                ]
            );

            res.json({
                message: "Wallpaper updated successfully."
            });

        } catch (error) {

            res.status(500).json({
                error: "Failed to update wallpaper."
            });
        }
    }
);

// ==========================================
// DELETE PERSONAL WALLPAPER
// ==========================================

router.delete(
    "/:id",
    requireAuth,

    async (req, res) => {

        try {

            if (!validId(req.params.id)) {

                return res.status(400).json({
                    error: "Invalid wallpaper ID."
                });
            }

            const [wallpapers] = await pool.query(
                `SELECT
                    id,
                    user_id,
                    cloudinary_public_id
                 FROM wallpapers
                 WHERE id = ?`,

                [req.params.id]
            );

            if (!wallpapers.length) {

                return res.status(404).json({
                    error: "Wallpaper not found."
                });
            }

            const wallpaper = wallpapers[0];

            if (!canManage(req.user, wallpaper)) {

                return res.status(403).json({
                    error: "You cannot delete this wallpaper."
                });
            }

            // Remove database record.
            // Foreign keys also remove associated
            // likes, saves and pins.

            const [result] = await pool.query(
                "DELETE FROM wallpapers WHERE id = ?",
                [wallpaper.id]
            );

            if (!result.affectedRows) {

                return res.status(404).json({
                    error: "Wallpaper already deleted."
                });
            }

            // Remove actual Cloudinary image.

            let cleanupPending = false;

            if (wallpaper.cloudinary_public_id) {

                try {

                    const cloudResult = await deleteImage(
                        wallpaper.cloudinary_public_id
                    );

                    if (
                        cloudResult.result !== "ok" &&
                        cloudResult.result !== "not found"
                    ) {
                        throw new Error("Cloudinary cleanup failed.");
                    }

                } catch (cloudError) {

                    cleanupPending = true;

                    console.error(
                        "Cloudinary cleanup required:",
                        wallpaper.cloudinary_public_id
                    );
                }
            }

            res.json({
                message: cleanupPending
                    ? "Wallpaper removed from Wallora. Cloud storage cleanup is pending."
                    : "Wallpaper deleted successfully.",

                cleanup_pending: cleanupPending
            });

        } catch (error) {

            console.error(
                "Wallpaper deletion error:",
                error.code
            );

            res.status(500).json({
                error: "Failed to delete wallpaper."
            });
        }
    }
);

// ==========================================
// DOWNLOAD COUNTER
// ==========================================

const downloadLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 30,
    message: {
        error: "Too many download requests."
    }
});

router.post(
    "/:id/download",
    downloadLimiter,

    async (req, res) => {

        try {

            if (!validId(req.params.id)) {

                return res.status(400).json({
                    error: "Invalid wallpaper ID."
                });
            }

            const [wallpapers] = await pool.query(
                `SELECT image_url
                 FROM wallpapers
                 WHERE id = ?`,

                [req.params.id]
            );

            if (!wallpapers.length) {

                return res.status(404).json({
                    error: "Wallpaper not found."
                });
            }

            await pool.query(
                `UPDATE wallpapers
                 SET downloads = COALESCE(downloads, 0) + 1
                 WHERE id = ?`,

                [req.params.id]
            );

            res.json({
                image_url: wallpapers[0].image_url
            });

        } catch (error) {

            res.status(500).json({
                error: "Download failed."
            });
        }
    }
);

module.exports = router;
