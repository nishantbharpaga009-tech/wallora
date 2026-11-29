const jwt = require("jsonwebtoken");
const { pool } = require("../config/database");

async function requireAuth(req, res, next) {
    const token = req.cookies?.wallora_token;

    if (!token) {
        return res.status(401).json({
            error: "Please sign in first."
        });
    }

    try {
        const decoded = jwt.verify(
            token,
            process.env.JWT_SECRET,
            { algorithms: ["HS256"] }
        );

        const [users] = await pool.query(
            `SELECT id, username, display_name,
                    avatar_url, is_guest, role
             FROM users WHERE id = ?`,
            [decoded.id]
        );

        if (!users.length) {
            return res.status(401).json({
                error: "Account not found."
            });
        }

        req.user = users[0];
        next();

    } catch (error) {
        return res.status(401).json({
            error: "Invalid or expired session."
        });
    }
}

module.exports = { requireAuth };