
const express = require("express");
const rateLimit = require("express-rate-limit");

const { pool } = require("../config/database");
const { requireAuth } = require("../middleware/auth");

const router = express.Router();

// ==========================================
// SOCIAL RATE LIMIT
// ==========================================

const socialLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 120,

    message: {
        error: "Too many requests. Please try again later."
    }
});

// ==========================================
// VALIDATION
// ==========================================

function validId(id) {

    return (
        /^[1-9]\d*$/.test(String(id)) &&
        Number.isSafeInteger(Number(id)) &&
        Number(id) <= 2147483647
    );
}

async function wallpaperExists(id) {

    const [rows] = await pool.query(
        "SELECT id FROM wallpapers WHERE id = ?",
        [id]
    );

    return rows.length > 0;
}

function handleError(res, error) {

    console.error(
        "Social error:",
        error.code || error.message
    );

    if (error.code === "ER_NO_REFERENCED_ROW_2") {

        return res.status(404).json({
            error: "Wallpaper or user no longer exists."
        });
    }

    return res.status(500).json({
        error: "Something went wrong. Please try again."
    });
}

// ==========================================
// SOCIAL INTERACTION TYPES
// ==========================================

const actions = [
    {
        name: "save",
        table: "saved_wallpapers",
        state: "saved"
    },

    {
        name: "pin",
        table: "pinned_wallpapers",
        state: "pinned"
    },

    {
        name: "like",
        table: "likes",
        state: "liked"
    }
];

// ==========================================
// SAVE, PIN AND LIKE WALLPAPERS
// ==========================================

for (const action of actions) {

    router.put(
        `/${action.name}/:id`,
        requireAuth,
        socialLimiter,

        async (req, res) => {

            try {

                const wallpaperId = req.params.id;

                if (!validId(wallpaperId)) {

                    return res.status(400).json({
                        error: "Invalid wallpaper ID."
                    });
                }

                if (!(await wallpaperExists(wallpaperId))) {

                    return res.status(404).json({
                        error: "Wallpaper not found."
                    });
                }

                await pool.query(
                    `INSERT INTO ${action.table}
                    (user_id, wallpaper_id)
                    VALUES (?, ?)
                    ON DUPLICATE KEY UPDATE
                    wallpaper_id = VALUES(wallpaper_id)`,

                    [
                        req.user.id,
                        wallpaperId
                    ]
                );

                res.json({
                    message: "Wallpaper updated successfully.",
                    wallpaper_id: wallpaperId,
                    [action.state]: true
                });

            } catch (error) {

                handleError(res, error);
            }
        }
    );

    // ======================================
    // UNSAVE, UNPIN AND UNLIKE
    // ======================================

    router.delete(
        `/${action.name}/:id`,
        requireAuth,
        socialLimiter,

        async (req, res) => {

            try {

                const wallpaperId = req.params.id;

                if (!validId(wallpaperId)) {

                    return res.status(400).json({
                        error: "Invalid wallpaper ID."
                    });
                }

                await pool.query(
                    `DELETE FROM ${action.table}
                     WHERE user_id = ?
                     AND wallpaper_id = ?`,

                    [
                        req.user.id,
                        wallpaperId
                    ]
                );

                res.json({
                    message: "Wallpaper updated successfully.",
                    wallpaper_id: wallpaperId,
                    [action.state]: false
                });

            } catch (error) {

                handleError(res, error);
            }
        }
    );
}

// ==========================================
// GET MY WALLPAPER INTERACTIONS
// ==========================================

router.get(
    "/state/:id",
    requireAuth,

    async (req, res) => {

        try {

            const wallpaperId = req.params.id;
            const userId = req.user.id;

            if (!validId(wallpaperId)) {

                return res.status(400).json({
                    error: "Invalid wallpaper ID."
                });
            }

            const [rows] = await pool.query(
                `SELECT

                    EXISTS(
                        SELECT 1
                        FROM saved_wallpapers
                        WHERE user_id = ?
                        AND wallpaper_id = ?
                    ) AS saved,

                    EXISTS(
                        SELECT 1
                        FROM pinned_wallpapers
                        WHERE user_id = ?
                        AND wallpaper_id = ?
                    ) AS pinned,

                    EXISTS(
                        SELECT 1
                        FROM likes
                        WHERE user_id = ?
                        AND wallpaper_id = ?
                    ) AS liked,

                    (
                        SELECT COUNT(*)
                        FROM likes
                        WHERE wallpaper_id = ?
                    ) AS likes_count,

                    (
                        SELECT COUNT(*)
                        FROM pinned_wallpapers
                        WHERE wallpaper_id = ?
                    ) AS pins_count`,

                [
                    userId,
                    wallpaperId,

                    userId,
                    wallpaperId,

                    userId,
                    wallpaperId,

                    wallpaperId,
                    wallpaperId
                ]
            );

            const state = rows[0];

            res.set("Cache-Control", "no-store");

            res.json({
                saved: Boolean(Number(state.saved)),
                pinned: Boolean(Number(state.pinned)),
                liked: Boolean(Number(state.liked)),
                likes_count: Number(state.likes_count),
                pins_count: Number(state.pins_count)
            });

        } catch (error) {

            handleError(res, error);
        }
    }
);

// ==========================================
// GET ALL MY INTERACTIONS
// ==========================================

router.get(
    "/me",
    requireAuth,

    async (req, res) => {

        try {

            const userId = req.user.id;

            const [
                [saved],
                [pinned],
                [liked]
            ] = await Promise.all([

                pool.query(
                    `SELECT wallpaper_id
                     FROM saved_wallpapers
                     WHERE user_id = ?`,
                    [userId]
                ),

                pool.query(
                    `SELECT wallpaper_id
                     FROM pinned_wallpapers
                     WHERE user_id = ?`,
                    [userId]
                ),

                pool.query(
                    `SELECT wallpaper_id
                     FROM likes
                     WHERE user_id = ?`,
                    [userId]
                )
            ]);

            res.set("Cache-Control", "no-store");

            res.json({

                saved: saved.map(
                    row => row.wallpaper_id
                ),

                pinned: pinned.map(
                    row => row.wallpaper_id
                ),

                liked: liked.map(
                    row => row.wallpaper_id
                )
            });

        } catch (error) {

            handleError(res, error);
        }
    }
);

// ==========================================
// FOLLOW CREATOR
// ==========================================

router.put(
    "/follow/:username",
    requireAuth,
    socialLimiter,

    async (req, res) => {

        try {

            if (req.user.is_guest) {

                return res.status(403).json({
                    error: "Upgrade your account to follow creators."
                });
            }

            const [users] = await pool.query(
                `SELECT id, username
                 FROM users
                 WHERE username = ?`,

                [req.params.username]
            );

            if (!users.length) {

                return res.status(404).json({
                    error: "User not found."
                });
            }

            const creator = users[0];

            if (
                String(creator.id) ===
                String(req.user.id)
            ) {

                return res.status(400).json({
                    error: "You cannot follow yourself."
                });
            }

            await pool.query(
                `INSERT INTO followers
                (follower_id, following_id)
                VALUES (?, ?)
                ON DUPLICATE KEY UPDATE
                following_id = VALUES(following_id)`,

                [
                    req.user.id,
                    creator.id
                ]
            );

            res.json({
                message: "Creator followed.",
                username: creator.username,
                following: true
            });

        } catch (error) {

            handleError(res, error);
        }
    }
);

// ==========================================
// UNFOLLOW CREATOR
// ==========================================

router.delete(
    "/follow/:username",
    requireAuth,
    socialLimiter,

    async (req, res) => {

        try {

            const [users] = await pool.query(
                `SELECT id, username
                 FROM users
                 WHERE username = ?`,

                [req.params.username]
            );

            if (!users.length) {

                return res.status(404).json({
                    error: "User not found."
                });
            }

            const creator = users[0];

            await pool.query(
                `DELETE FROM followers
                 WHERE follower_id = ?
                 AND following_id = ?`,

                [
                    req.user.id,
                    creator.id
                ]
            );

            res.json({
                message: "Creator unfollowed.",
                username: creator.username,
                following: false
            });

        } catch (error) {

            handleError(res, error);
        }
    }
);

// ==========================================
// CHECK FOLLOW STATUS
// ==========================================

router.get(
    "/follow/:username",
    requireAuth,

    async (req, res) => {

        try {

            const [rows] = await pool.query(
                `SELECT

                    u.username,

                    EXISTS(
                        SELECT 1
                        FROM followers
                        WHERE follower_id = ?
                        AND following_id = u.id
                    ) AS following,

                    (
                        SELECT COUNT(*)
                        FROM followers
                        WHERE following_id = u.id
                    ) AS followers_count

                 FROM users u

                 WHERE u.username = ?`,

                [
                    req.user.id,
                    req.params.username
                ]
            );

            if (!rows.length) {

                return res.status(404).json({
                    error: "User not found."
                });
            }

            res.set("Cache-Control", "no-store");

            res.json({
                username: rows[0].username,

                following: Boolean(
                    Number(rows[0].following)
                ),

                followers_count: Number(
                    rows[0].followers_count
                )
            });

        } catch (error) {

            handleError(res, error);
        }
    }
);

// ==========================================
// GET CREATOR'S FOLLOWERS
// ==========================================

router.get(
    "/followers/:username",

    async (req, res) => {

        try {

            const limit = Math.min(
                100,
                Math.max(
                    1,
                    parseInt(req.query.limit, 10) || 50
                )
            );

            const offset = Math.max(
                0,
                Math.min(
                    100000,
                    parseInt(req.query.offset, 10) || 0
                )
            );

            const [followers] = await pool.query(
                `SELECT

                    u.username,
                    u.display_name,
                    u.avatar_url,
                    u.is_guest

                 FROM followers f

                 JOIN users u
                    ON f.follower_id = u.id

                 JOIN users creator
                    ON f.following_id = creator.id

                 WHERE creator.username = ?

                 ORDER BY f.created_at DESC
                 LIMIT ? OFFSET ?`,

                [
                    req.params.username,
                    limit,
                    offset
                ]
            );

            res.json(followers);

        } catch (error) {

            handleError(res, error);
        }
    }
);

// ==========================================
// GET ACCOUNTS A CREATOR FOLLOWS
// ==========================================

router.get(
    "/following/:username",

    async (req, res) => {

        try {

            const limit = Math.min(
                100,
                Math.max(
                    1,
                    parseInt(req.query.limit, 10) || 50
                )
            );

            const offset = Math.max(
                0,
                Math.min(
                    100000,
                    parseInt(req.query.offset, 10) || 0
                )
            );

            const [following] = await pool.query(
                `SELECT

                    u.username,
                    u.display_name,
                    u.avatar_url,
                    u.is_guest

                 FROM followers f

                 JOIN users u
                    ON f.following_id = u.id

                 JOIN users creator
                    ON f.follower_id = creator.id

                 WHERE creator.username = ?

                 ORDER BY f.created_at DESC
                 LIMIT ? OFFSET ?`,

                [
                    req.params.username,
                    limit,
                    offset
                ]
            );

            res.json(following);

        } catch (error) {

            handleError(res, error);
        }
    }
);

module.exports = router;
