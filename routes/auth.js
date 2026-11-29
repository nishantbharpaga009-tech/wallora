
const express = require("express");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const crypto = require("crypto");
const rateLimit = require("express-rate-limit");

const { pool } = require("../config/database");
const { requireAuth } = require("../middleware/auth");

const router = express.Router();

// ==========================================
// RATE LIMITING
// ==========================================

const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 30,
    message: {
        error: "Too many attempts. Please try again later."
    }
});

// ==========================================
// SESSION CONFIGURATION
// ==========================================

function createSession(res, userId, isGuest = false) {

    const sessionDays = isGuest ? 365 : 7;

    const token = jwt.sign(
        {
            id: String(userId)
        },
        process.env.JWT_SECRET,
        {
            algorithm: "HS256",
            expiresIn: `${sessionDays}d`
        }
    );

    res.cookie("wallora_token", token, {
        httpOnly: true,
        secure: process.env.NODE_ENV === "production",
        sameSite: "strict",
        maxAge: sessionDays * 24 * 60 * 60 * 1000,
        path: "/"
    });
}

// ==========================================
// VALIDATE ACCOUNT DETAILS
// ==========================================

function validateAccount(username, email, password) {

    return (
        typeof username === "string" &&
        /^[a-zA-Z0-9_]{3,30}$/.test(username) &&
        !username.toLowerCase().startsWith("guest_") &&
        username.toLowerCase() !== "me" &&

        typeof email === "string" &&
        email.length <= 255 &&
        /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) &&

        typeof password === "string" &&
        password.length >= 8 &&
        Buffer.byteLength(password, "utf8") <= 72
    );
}

// ==========================================
// REGISTER ACCOUNT
// ==========================================

router.post("/register", authLimiter, async (req, res) => {

    try {

        const { username, email, password } = req.body || {};

        if (!validateAccount(username, email, password)) {

            return res.status(400).json({
                error: "Enter a valid username, email and password."
            });
        }

        const passwordHash = await bcrypt.hash(password, 12);

        const [result] = await pool.query(
            `INSERT INTO users
            (
                username,
                email,
                password_hash,
                display_name,
                is_guest
            )
            VALUES (?, ?, ?, ?, FALSE)`,

            [
                username,
                email.trim().toLowerCase(),
                passwordHash,
                username
            ]
        );

        createSession(res, result.insertId, false);

        res.status(201).json({
            message: "Account created successfully.",
            username,
            is_guest: false
        });

    } catch (error) {

        if (error.code === "ER_DUP_ENTRY") {

            return res.status(409).json({
                error: "Username or email already exists."
            });
        }

        console.error("Registration error:", error.code);

        res.status(500).json({
            error: "Registration failed."
        });
    }
});

// ==========================================
// LOGIN WITH USERNAME OR EMAIL
// ==========================================

router.post("/login", authLimiter, async (req, res) => {

    try {

        const { password } = req.body || {};

        // Supports the new frontend and old email login.

        const rawIdentifier =
            req.body?.identifier ??
            req.body?.email ??
            req.body?.username;

        if (
            typeof rawIdentifier !== "string" ||
            typeof password !== "string" ||
            Buffer.byteLength(password, "utf8") > 72 ||
            !password.length
        ) {

            return res.status(400).json({
                error: "Username or email and password are required."
            });
        }

        const identifier = rawIdentifier.trim();

        if (!identifier || identifier.length > 255) {

            return res.status(400).json({
                error: "Enter a valid username or email."
            });
        }

        let users;

        // EMAIL LOGIN

        if (identifier.includes("@")) {

            [users] = await pool.query(
                `SELECT id, username, password_hash
                 FROM users
                 WHERE email = ?
                 AND is_guest = FALSE
                 LIMIT 1`,

                [identifier.toLowerCase()]
            );

        } else {

            // USERNAME LOGIN

            [users] = await pool.query(
                `SELECT id, username, password_hash
                 FROM users
                 WHERE username = ?
                 AND is_guest = FALSE
                 LIMIT 1`,

                [identifier]
            );
        }

        const user = users[0];

        if (
            !user ||
            !user.password_hash ||
            !(await bcrypt.compare(password, user.password_hash))
        ) {

            return res.status(401).json({
                error: "Invalid username, email or password."
            });
        }

        createSession(res, user.id, false);

        res.json({
            message: "Login successful.",
            username: user.username,
            is_guest: false
        });

    } catch (error) {

        console.error("Login error:", error.code);

        res.status(500).json({
            error: "Login failed."
        });
    }
});

// ==========================================
// PERMANENT GUEST ACCOUNT
// ==========================================

router.post("/guest", authLimiter, async (req, res) => {

    try {

        const existingToken = req.cookies?.wallora_token;

        let decoded = null;

        if (existingToken) {

            try {

                decoded = jwt.verify(
                    existingToken,
                    process.env.JWT_SECRET,
                    {
                        algorithms: ["HS256"]
                    }
                );

            } catch {

                // Invalid or expired session.
            }
        }

        // Reuse existing account.

        if (decoded?.id) {

            const [existingUsers] = await pool.query(
                `SELECT id, username, is_guest
                 FROM users
                 WHERE id = ?`,

                [decoded.id]
            );

            const existingUser = existingUsers[0];

            if (existingUser) {

                createSession(
                    res,
                    existingUser.id,
                    Boolean(Number(existingUser.is_guest))
                );

                return res.json({
                    message: "Welcome back to Wallora.",
                    username: existingUser.username,
                    is_guest: Boolean(Number(existingUser.is_guest))
                });
            }
        }

        // Create new permanent guest identity.

        const guestId = crypto
            .randomBytes(6)
            .toString("hex");

        const username = `Guest_${guestId}`;

        const [result] = await pool.query(
            `INSERT INTO users
            (
                username,
                display_name,
                is_guest
            )
            VALUES (?, ?, TRUE)`,

            [
                username,
                username
            ]
        );

        createSession(res, result.insertId, true);

        res.status(201).json({
            message: "Permanent guest account created.",
            username,
            is_guest: true
        });

    } catch (error) {

        console.error("Guest account error:", error.code);

        res.status(500).json({
            error: "Could not create guest account."
        });
    }
});

// ==========================================
// UPGRADE GUEST ACCOUNT
// ==========================================

router.post(
    "/upgrade",
    authLimiter,
    requireAuth,

    async (req, res) => {

        try {

            if (!Number(req.user.is_guest)) {

                return res.status(400).json({
                    error: "You already have a registered account."
                });
            }

            const {
                username,
                email,
                password
            } = req.body || {};

            if (!validateAccount(username, email, password)) {

                return res.status(400).json({
                    error: "Enter valid account details."
                });
            }

            const passwordHash = await bcrypt.hash(
                password,
                12
            );

            const [result] = await pool.query(
                `UPDATE users SET
                    username = ?,
                    email = ?,
                    password_hash = ?,
                    display_name = ?,
                    is_guest = FALSE
                 WHERE id = ?
                 AND is_guest = TRUE`,

                [
                    username,
                    email.trim().toLowerCase(),
                    passwordHash,
                    username,
                    req.user.id
                ]
            );

            if (!result.affectedRows) {

                return res.status(409).json({
                    error: "Account has already been upgraded."
                });
            }

            createSession(res, req.user.id, false);

            res.json({
                message: "Account upgraded successfully.",
                username,
                is_guest: false
            });

        } catch (error) {

            if (error.code === "ER_DUP_ENTRY") {

                return res.status(409).json({
                    error: "Username or email already exists."
                });
            }

            console.error("Upgrade error:", error.code);

            res.status(500).json({
                error: "Account upgrade failed."
            });
        }
    }
);

// ==========================================
// CURRENT USER AND SESSION RENEWAL
// ==========================================

router.get("/me", requireAuth, (req, res) => {

    res.set("Cache-Control", "no-store");

    // Renew returning guest sessions.

    if (Number(req.user.is_guest)) {

        createSession(
            res,
            req.user.id,
            true
        );
    }

    res.json(req.user);
});

// ==========================================
// LOGOUT
// ==========================================

router.post("/logout", (req, res) => {

    res.clearCookie("wallora_token", {
        httpOnly: true,
        secure: process.env.NODE_ENV === "production",
        sameSite: "strict",
        path: "/"
    });

    res.json({
        message: "Logged out successfully."
    });
});

module.exports = router;
