
const express = require("express");
const multer = require("multer");

const { pool } = require("../config/database");

const {
    uploadImage,
    deleteImage
} = require("../config/cloudinary");

const { requireAuth } = require("../middleware/auth");

const router = express.Router();

// ==========================================
// PROFILE PICTURE CONFIGURATION
// ==========================================

const upload = multer({
    storage: multer.memoryStorage(),

    limits: {
        fileSize: 5 * 1024 * 1024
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
            cb(new Error("Only JPG, PNG and WEBP are allowed."));
        }
    }
});

// ==========================================
// REGISTERED ACCOUNT CHECK
// ==========================================

function requireRegistered(req, res, next) {

    if (req.user.is_guest) {

        return res.status(403).json({
            error: "Upgrade your guest account to customise your profile."
        });
    }

    next();
}

// ==========================================
// ERROR HANDLER
// ==========================================

function handleError(res, error) {

    console.error(
        "Profile error:",
        error.code || "Unknown error"
    );

    return res.status(500).json({
        error: "Something went wrong. Please try again."
    });
}

// ==========================================
// PAGINATION
// ==========================================

function getPagination(req) {

    const requestedLimit = Number(req.query.limit);
    const requestedOffset = Number(req.query.offset);

    const limit =
        Number.isSafeInteger(requestedLimit) &&
        requestedLimit > 0
            ? Math.min(requestedLimit, 100)
            : 50;

    const offset =
        Number.isSafeInteger(requestedOffset) &&
        requestedOffset >= 0
            ? requestedOffset
            : 0;

    return { limit, offset };
}

// ==========================================
// GET PROFILE WITH STATISTICS
// ==========================================

async function getProfile(column, value) {

    const field = column === "id"
        ? "u.id"
        : "u.username";

    const [users] = await pool.query(
        `SELECT
            u.id,
            u.username,
            u.display_name,
            u.bio,
            u.avatar_url,
            u.is_guest,
            u.created_at,

            (
                SELECT COUNT(*)
                FROM wallpapers
                WHERE user_id = u.id
            ) AS uploads_count,

            (
                SELECT COUNT(*)
                FROM pinned_wallpapers
                WHERE user_id = u.id
            ) AS pins_count,

            (
                SELECT COUNT(*)
                FROM followers
                WHERE following_id = u.id
            ) AS followers_count,

            (
                SELECT COUNT(*)
                FROM followers
                WHERE follower_id = u.id
            ) AS following_count

         FROM users u
         WHERE ${field} = ?
         LIMIT 1`,

        [value]
    );

    return users[0] || null;
}

// ==========================================
// GET MY PROFILE
// ==========================================

router.get("/me", requireAuth, async (req, res) => {

    try {

        const user = await getProfile(
            "id",
            req.user.id
        );

        if (!user) {

            return res.status(404).json({
                error: "Profile not found."
            });
        }

        const [saved] = await pool.query(
            `SELECT COUNT(*) AS saved_count
             FROM saved_wallpapers
             WHERE user_id = ?`,
            [req.user.id]
        );

        res.set("Cache-Control", "no-store");

        res.json({
            ...user,
            saved_count: saved[0].saved_count,
            role: req.user.role
        });

    } catch (error) {
        handleError(res, error);
    }
});

// ==========================================
// UPDATE MY PROFILE
// ==========================================

router.put(
    "/me",
    requireAuth,
    requireRegistered,

    async (req, res) => {

        try {

            const { display_name, bio } = req.body;

            if (
                typeof display_name !== "string" ||
                !display_name.trim() ||
                display_name.trim().length > 100
            ) {

                return res.status(400).json({
                    error: "Enter a valid display name."
                });
            }

            if (
                typeof bio !== "string" ||
                bio.length > 500
            ) {

                return res.status(400).json({
                    error: "Bio must be under 500 characters."
                });
            }

            await pool.query(
                `UPDATE users SET
                    display_name = ?,
                    bio = ?
                 WHERE id = ?`,

                [
                    display_name.trim(),
                    bio.trim(),
                    req.user.id
                ]
            );

            const profile = await getProfile(
                "id",
                req.user.id
            );

            res.json({
                message: "Profile updated successfully.",
                profile
            });

        } catch (error) {
            handleError(res, error);
        }
    }
);

// ==========================================
// UPLOAD PROFILE PICTURE
// ==========================================

router.post(
    "/me/avatar",
    requireAuth,
    requireRegistered,
    upload.single("avatar"),

    async (req, res) => {

        let uploadedImage;
        let committed = false;

        try {

            if (!req.file) {

                return res.status(400).json({
                    error: "Select a profile picture."
                });
            }

            const buffer = req.file.buffer;

            const isPNG =
                buffer.length >= 8 &&
                buffer.subarray(0, 8).equals(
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

            if (!isPNG && !isJPEG && !isWEBP) {

                return res.status(400).json({
                    error: "Invalid image format."
                });
            }

            const [users] = await pool.query(
                `SELECT avatar_public_id
                 FROM users
                 WHERE id = ?`,
                [req.user.id]
            );

            if (!users.length) {

                return res.status(404).json({
                    error: "Account not found."
                });
            }

            const oldAvatar = users[0].avatar_public_id;

            uploadedImage = await uploadImage(
                buffer,
                "wallora/avatars"
            );

            const [result] = await pool.query(
                `UPDATE users SET
                    avatar_url = ?,
                    avatar_public_id = ?
                 WHERE id = ?
                 AND avatar_public_id <=> ?`,

                [
                    uploadedImage.secure_url,
                    uploadedImage.public_id,
                    req.user.id,
                    oldAvatar
                ]
            );

            if (!result.affectedRows) {

                await deleteImage(
                    uploadedImage.public_id
                ).catch(console.error);

                return res.status(409).json({
                    error: "Profile changed. Please try again."
                });
            }

            committed = true;

            if (oldAvatar) {

                await deleteImage(oldAvatar)
                    .catch(console.error);
            }

            res.json({
                message: "Profile picture updated.",
                avatar_url: uploadedImage.secure_url
            });

        } catch (error) {

            if (uploadedImage && !committed) {

                await deleteImage(
                    uploadedImage.public_id
                ).catch(console.error);
            }

            handleError(res, error);
        }
    }
);

// ==========================================
// REMOVE PROFILE PICTURE
// ==========================================

router.delete(
    "/me/avatar",
    requireAuth,
    requireRegistered,

    async (req, res) => {

        try {

            const [users] = await pool.query(
                `SELECT avatar_public_id
                 FROM users WHERE id = ?`,
                [req.user.id]
            );

            if (!users.length) {

                return res.status(404).json({
                    error: "Account not found."
                });
            }

            const publicId = users[0].avatar_public_id;

            const [result] = await pool.query(
                `UPDATE users SET
                    avatar_url = NULL,
                    avatar_public_id = NULL
                 WHERE id = ?
                 AND avatar_public_id <=> ?`,

                [req.user.id, publicId]
            );

            if (!result.affectedRows && publicId) {

                return res.status(409).json({
                    error: "Profile changed. Please try again."
                });
            }

            if (publicId) {

                await deleteImage(publicId)
                    .catch(console.error);
            }

            res.json({
                message: "Profile picture removed."
            });

        } catch (error) {
            handleError(res, error);
        }
    }
);

// ==========================================
// GET MY UPLOADS
// ==========================================

router.get(
    "/me/uploads",
    requireAuth,

    async (req, res) => {

        try {

            const { limit, offset } = getPagination(req);

            const [wallpapers] = await pool.query(
                `SELECT *
                 FROM wallpapers
                 WHERE user_id = ?
                 ORDER BY id DESC
                 LIMIT ? OFFSET ?`,

                [req.user.id, limit, offset]
            );

            res.set("Cache-Control", "no-store");

            res.json(wallpapers);

        } catch (error) {
            handleError(res, error);
        }
    }
);

// ==========================================
// GET MY SAVED WALLPAPERS
// ==========================================

router.get(
    "/me/saved",
    requireAuth,

    async (req, res) => {

        try {

            const { limit, offset } = getPagination(req);

            const [wallpapers] = await pool.query(
                `SELECT
                    w.id,
                    w.title,
                    w.category,
                    w.image_url,
                    w.downloads,
                    w.is_ai_generated,
                    w.created_at,
                    u.username AS creator_username,
                    s.created_at AS saved_at

                 FROM saved_wallpapers s

                 JOIN wallpapers w
                    ON s.wallpaper_id = w.id

                 LEFT JOIN users u
                    ON w.user_id = u.id

                 WHERE s.user_id = ?

                 ORDER BY s.created_at DESC
                 LIMIT ? OFFSET ?`,

                [req.user.id, limit, offset]
            );

            res.set("Cache-Control", "no-store");

            res.json(wallpapers);

        } catch (error) {
            handleError(res, error);
        }
    }
);

// ==========================================
// GET PUBLIC USER PROFILE
// ==========================================

router.get("/:username", async (req, res) => {

    try {

        const profile = await getProfile(
            "username",
            req.params.username
        );

        if (!profile) {

            return res.status(404).json({
                error: "User not found."
            });
        }

        res.json(profile);

    } catch (error) {
        handleError(res, error);
    }
});

// ==========================================
// GET PUBLIC USER UPLOADS
// ==========================================

router.get("/:username/uploads", async (req, res) => {

    try {

        const { limit, offset } = getPagination(req);

        const [wallpapers] = await pool.query(
            `SELECT
                w.id,
                w.title,
                w.category,
                w.image_url,
                w.downloads,
                w.created_at,
                w.is_ai_generated,
                u.username AS creator_username

             FROM wallpapers w

             JOIN users u
                ON w.user_id = u.id

             WHERE u.username = ?

             ORDER BY w.id DESC
             LIMIT ? OFFSET ?`,

            [req.params.username, limit, offset]
        );

        res.json(wallpapers);

    } catch (error) {
        handleError(res, error);
    }
});

// ==========================================
// GET PUBLIC PINNED WALLPAPERS
// ==========================================

router.get("/:username/pinned", async (req, res) => {

    try {

        const { limit, offset } = getPagination(req);

        const [wallpapers] = await pool.query(
            `SELECT
                w.id,
                w.title,
                w.category,
                w.image_url,
                w.downloads,
                w.is_ai_generated,
                w.created_at,
                creator.username AS creator_username,
                p.created_at AS pinned_at

             FROM pinned_wallpapers p

             JOIN users owner
                ON p.user_id = owner.id

             JOIN wallpapers w
                ON p.wallpaper_id = w.id

             LEFT JOIN users creator
                ON w.user_id = creator.id

             WHERE owner.username = ?

             ORDER BY p.created_at DESC
             LIMIT ? OFFSET ?`,

            [req.params.username, limit, offset]
        );

        res.json(wallpapers);

    } catch (error) {
        handleError(res, error);
    }
});

module.exports = router;
