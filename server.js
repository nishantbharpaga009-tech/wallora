
require("dotenv").config();

const express = require("express");
const path = require("path");
const helmet = require("helmet");
const cookieParser = require("cookie-parser");
const rateLimit = require("express-rate-limit");
const multer = require("multer");

// ==========================================
// IMPORT CONFIGURATION
// ==========================================

const {
    pool,
    testConnection
} = require("./config/database");

// ==========================================
// IMPORT ROUTES
// ==========================================

const authRoutes = require("./routes/auth");
const userRoutes = require("./routes/users");
const wallpaperRoutes = require("./routes/wallpapers");
const socialRoutes = require("./routes/social");
const aiRoutes = require("./routes/ai");

// ==========================================
// APPLICATION CONFIGURATION
// ==========================================

const app = express();

const PORT = Number(process.env.PORT || 3000);

const isProduction =
    process.env.NODE_ENV === "production";

const aiEnabled =
    process.env.ENABLE_AI === "true" &&
    !!process.env.OPENAI_API_KEY;

app.disable("x-powered-by");

// Render reverse proxy

if (process.env.RENDER === "true") {
    app.set("trust proxy", 1);
}

// ==========================================
// SECURITY CONFIGURATION
// ==========================================

app.use(
    helmet({

        contentSecurityPolicy: {
            directives: {

                defaultSrc: ["'self'"],

                scriptSrc: [
                    "'self'",
                    "'unsafe-inline'"
                ],

                styleSrc: [
                    "'self'",
                    "'unsafe-inline'",
                    "https://fonts.googleapis.com"
                ],

                imgSrc: [
                    "'self'",
                    "data:",
                    "blob:",
                    "https:"
                ],

                fontSrc: [
                    "'self'",
                    "data:",
                    "https://fonts.gstatic.com"
                ],

                connectSrc: [
                    "'self'",
                    "https://res.cloudinary.com"
                ],

                objectSrc: ["'none'"],

                frameAncestors: ["'none'"],

                upgradeInsecureRequests:
                    isProduction ? [] : null
            }
        },

        crossOriginEmbedderPolicy: false
    })
);

// ==========================================
// REQUEST CONFIGURATION
// ==========================================

app.use(express.json({
    limit: "1mb"
}));

app.use(express.urlencoded({
    extended: true,
    limit: "1mb"
}));

app.use(cookieParser());

// ==========================================
// GLOBAL API RATE LIMIT
// ==========================================

const apiLimiter = rateLimit({

    windowMs: 15 * 60 * 1000,

    max: 600,

    standardHeaders: true,

    legacyHeaders: false,

    message: {
        error: "Too many requests. Please try again later."
    }
});

app.use("/api", apiLimiter);

// Prevent caching of personal API responses.

app.use("/api", (req, res, next) => {

    res.set("Cache-Control", "no-store");

    next();
});

// ==========================================
// BACKEND HEALTH CHECK
// ==========================================

app.get("/api/test", async (req, res) => {

    try {

        await pool.query("SELECT 1");

        res.json({

            message: "Wallora 2.0 backend is working!",

            version: "2.0.0",

            database: "TiDB Cloud connected",

            storage: "Cloudinary",

            ai_enabled: aiEnabled,

            status: "online"
        });

    } catch (error) {

        console.error(
            "Health check failed:",
            error.code || error.message
        );

        res.status(503).json({

            message: "Wallora server is running.",

            database: "Disconnected",

            status: "unavailable"
        });
    }
});

// ==========================================
// CONNECT ALL API ROUTES
// ==========================================

// Account registration, login and guests

app.use("/api/auth", authRoutes);

// User profiles and collections

app.use("/api/users", userRoutes);

// Wallpaper uploads, browsing and deletion

app.use("/api/wallpapers", wallpaperRoutes);

// Likes, saves, pins and followers

app.use("/api/social", socialRoutes);

// AI generation, editing and publishing

app.use("/api/ai", aiRoutes);

// ==========================================
// LEGACY WALLPAPER SUPPORT
// ==========================================

// Keeps existing local wallpapers accessible
// during the migration to Cloudinary.

app.use(
    "/uploads",

    express.static(
        path.join(__dirname, "uploads"),
        {
            dotfiles: "deny",
            index: false
        }
    )
);

// ==========================================
// FRONTEND CONFIGURATION
// ==========================================

app.use(
    express.static(
        path.join(__dirname, "public"),
        {
            dotfiles: "deny"
        }
    )
);

app.get("/", (req, res) => {

    res.sendFile(
        path.join(__dirname, "public", "index.html")
    );
});

// ==========================================
// API NOT FOUND
// ==========================================

app.use("/api", (req, res) => {

    res.status(404).json({
        error: "API endpoint not found."
    });
});

// ==========================================
// PAGE NOT FOUND
// ==========================================

app.use((req, res) => {

    res.status(404).send("Page not found.");
});

// ==========================================
// GLOBAL ERROR HANDLER
// ==========================================

app.use((error, req, res, next) => {

    if (res.headersSent) {
        return next(error);
    }

    console.error(
        "Server error:",
        error.code || error.message
    );

    if (error instanceof multer.MulterError) {

        if (error.code === "LIMIT_FILE_SIZE") {

            return res.status(413).json({
                error: "Selected image is too large."
            });
        }

        return res.status(400).json({
            error: "Invalid file upload."
        });
    }

    if (error.type === "entity.too.large") {

        return res.status(413).json({
            error: "Request is too large."
        });
    }

    if (
        error instanceof SyntaxError &&
        error.status === 400
    ) {

        return res.status(400).json({
            error: "Invalid request data."
        });
    }

    if (
        error.message?.startsWith("Only JPG")
    ) {

        return res.status(400).json({
            error: "Only JPG, PNG and WEBP images are allowed."
        });
    }

    res.status(500).json({
        error: "Something went wrong. Please try again."
    });
});

// ==========================================
// VALIDATE ENVIRONMENT VARIABLES
// ==========================================

function validateEnvironment() {

    const requiredVariables = [

        "DB_HOST",
        "DB_PORT",
        "DB_USER",
        "DB_PASSWORD",
        "DB_NAME",

        "JWT_SECRET",

        "CLOUDINARY_CLOUD_NAME",
        "CLOUDINARY_API_KEY",
        "CLOUDINARY_API_SECRET"
    ];

    const missing = requiredVariables.filter(
        name => !process.env[name]?.trim()
    );

    if (missing.length) {

        throw new Error(
            `Missing environment variables: ${missing.join(", ")}`
        );
    }

    if (process.env.JWT_SECRET.length < 32) {

        throw new Error(
            "JWT_SECRET must contain at least 32 characters."
        );
    }
}

// ==========================================
// START WALLORA 2.0
// ==========================================

async function startServer() {

    try {

        validateEnvironment();

        await testConnection();

        const server = app.listen(
            PORT,
            "0.0.0.0",

            () => {

                console.log("");
                console.log("--------------------------------------");
                console.log("       WALLORA 2.0");
                console.log("       Wallpapers at a Glance");
                console.log("--------------------------------------");
                console.log(`Server: http://localhost:${PORT}`);
                console.log("Database: TiDB Cloud");
                console.log("Storage: Cloudinary");
                console.log("Authentication: Enabled");
                console.log("Guest Accounts: Enabled");
                console.log("Social Features: Enabled");
                console.log(`AI Studio: ${aiEnabled ? "Enabled" : "Disabled"}`);
                console.log("--------------------------------------");
                console.log("");
            }
        );

        // Graceful server shutdown

        function shutdown() {

            console.log("Stopping Wallora...");

            server.close(async () => {

                try {

                    await pool.end();

                } finally {

                    process.exit(0);
                }
            });

            setTimeout(() => {
                process.exit(1);
            }, 10000).unref();
        }

        process.once("SIGINT", shutdown);
        process.once("SIGTERM", shutdown);

    } catch (error) {

        console.error(
            "Wallora startup failed:",
            error.message
        );

        process.exit(1);
    }
}

startServer();
