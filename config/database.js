const mysql = require("mysql2/promise");
require("dotenv").config();

const pool = mysql.createPool({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 4000),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,

    ssl: {
        minVersion: "TLSv1.2",
        rejectUnauthorized: true
    },

    waitForConnections: true,
    connectionLimit: 5,
    queueLimit: 0,
    supportBigNumbers: true,
    bigNumberStrings: true
});

async function testConnection() {
    const connection = await pool.getConnection();

    try {
        await connection.ping();
        console.log("TiDB Cloud connected successfully!");
    } finally {
        connection.release();
    }
}

module.exports = {
    pool,
    testConnection
};