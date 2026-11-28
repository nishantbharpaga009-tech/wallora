require("dotenv").config();

const express = require("express");
const path = require("path");
const fs = require("fs");
const multer = require("multer");
const mysql = require("mysql2");
const OpenAI = require("openai");
const { toFile } = require("openai");

const app = express();
const PORT = 3000;

if (!process.env.OPENAI_API_KEY) {
    console.warn("WARNING: OPENAI_API_KEY is not set in .env");
}

const openai = new OpenAI({
    apiKey: process.env.OPENAI_API_KEY
});

const uploadsDir = path.join(__dirname, "uploads");
const aiResultsDir = path.join(__dirname, "ai-results");

if (!fs.existsSync(uploadsDir)) {
    fs.mkdirSync(uploadsDir, {
        recursive: true
    });
}

if (!fs.existsSync(aiResultsDir)) {
    fs.mkdirSync(aiResultsDir, {
        recursive: true
    });
}

const db = mysql.createConnection({
    host: "localhost",
    user: "root",

    password: process.env.MYSQL_PASSWORD || "",

    database: "wallora"
});


db.connect((err) => {

    if (err) {

        console.error(
            "MySQL connection failed:",
            err
        );

        return;
    }

    console.log(
        "MySQL connected successfully!"
    );

});

app.use(
    express.json({
        limit: "20mb"
    })
);

app.use(
    express.urlencoded({
        extended: true,
        limit: "20mb"
    })
);

app.use(
    express.static(
        path.join(__dirname, "public")
    )
);

app.use(
    "/uploads",
    express.static(uploadsDir)
);

app.use(
    "/ai-results",
    express.static(aiResultsDir)
);

const storage = multer.diskStorage({

    destination: function (req, file, cb) {

        cb(
            null,
            uploadsDir
        );

    },

    filename: function (req, file, cb) {

        const uniqueName =
            Date.now() +
            "-" +
            file.originalname.replace(
                /\s+/g,
                "-"
            );

        cb(
            null,
            uniqueName
        );

    }

});


const upload = multer({
    storage: storage
});

app.post(
    "/api/upload",
    upload.single("image"),

    (req, res) => {

        const {
            title,
            category
        } = req.body;


        if (!req.file) {

            return res
                .status(400)
                .json({
                    error:
                        "No image uploaded"
                });

        }


        const imageUrl =
            `/uploads/${req.file.filename}`;


        const sql = `
            INSERT INTO wallpapers
            (title, category, image_url)
            VALUES (?, ?, ?)
        `;


        db.query(
            sql,

            [
                title,
                category,
                imageUrl
            ],

            (err, result) => {

                if (err) {

                    console.error(
                        "Database error:",
                        err
                    );

                    return res
                        .status(500)
                        .json({
                            error:
                                "Failed to save wallpaper"
                        });

                }


                res.json({

                    message:
                        "Wallpaper uploaded successfully",

                    id:
                        result.insertId,

                    image_url:
                        imageUrl

                });

            }
        );

    }
);

app.get(
    "/api/wallpapers",

    (req, res) => {

        const sql = `
            SELECT
                id,
                title,
                category,
                image_url,
                downloads,
                created_at
            FROM wallpapers
            ORDER BY id DESC
        `;


        db.query(
            sql,

            (err, results) => {

                if (err) {

                    console.error(
                        "Database error:",
                        err
                    );

                    return res
                        .status(500)
                        .json({
                            error:
                                "Failed to load wallpapers"
                        });

                }


                res.json(results);

            }
        );

    }
);

app.get(
    "/api/test",

    (req, res) => {

        res.json({

            message:
                "Wallora backend is working!"

        });

    }
);

function detectImageType(buffer) {

    if (
        buffer[0] === 0x89 &&
        buffer[1] === 0x50 &&
        buffer[2] === 0x4E &&
        buffer[3] === 0x47
    ) {

        return {

            mime:
                "image/png",

            extension:
                "png"

        };

    }

    if (
        buffer[0] === 0xFF &&
        buffer[1] === 0xD8 &&
        buffer[2] === 0xFF
    ) {

        return {

            mime:
                "image/jpeg",

            extension:
                "jpg"

        };

    }

    if (
        buffer.toString(
            "ascii",
            0,
            4
        ) === "RIFF" &&

        buffer.toString(
            "ascii",
            8,
            12
        ) === "WEBP"
    ) {

        return {

            mime:
                "image/webp",

            extension:
                "webp"

        };

    }


    return null;

}

async function downloadRemoteImage(
    imageUrl
) {

    const response =
        await fetch(
            imageUrl
        );


    if (!response.ok) {

        throw new Error(
            `Failed to download original image: ${response.status}`
        );

    }


    const arrayBuffer =
        await response.arrayBuffer();


    return Buffer.from(
        arrayBuffer
    );

}

async function getImageBuffer(
    imageUrl
) {

    if (
        imageUrl.startsWith(
            "/uploads/"
        )
    ) {

        const filename =
            path.basename(
                imageUrl
            );


        const filePath =
            path.join(
                uploadsDir,
                filename
            );


        if (
            !fs.existsSync(
                filePath
            )
        ) {

            throw new Error(
                "Original Wallora image was not found."
            );

        }


        return fs.readFileSync(
            filePath
        );

    }

    if (
        imageUrl.startsWith(
            "http://"
        ) ||
        imageUrl.startsWith(
            "https://"
        )
    ) {

        return await downloadRemoteImage(
            imageUrl
        );

    }


    throw new Error(
        "Invalid image URL."
    );

}


app.post(
    "/api/ai-generate",

    async (req, res) => {

        try {

            const {
                prompt
            } = req.body;


            if (!prompt) {

                return res
                    .status(400)
                    .json({

                        error:
                            "Prompt is required."

                    });

            }


            if (
                !process.env.OPENAI_API_KEY
            ) {

                return res
                    .status(500)
                    .json({

                        error:
                            "OpenAI API key is not configured."

                    });

            }


            console.log(
                "Generating AI wallpaper..."
            );


            const result =
                await openai.images.generate({

                    model:
                        "gpt-image-2",

                    prompt:
                        `Create a high-quality wallpaper.

                        User request:
                        ${prompt}

                        Make it visually impressive and
                        suitable for a phone or desktop wallpaper.

                        Use cinematic composition,
                        high detail, strong lighting,
                        and clean visual quality.

                        Do not add unnecessary text.
                        `

                });


            const imageBase64 =
                result.data?.[0]?.b64_json;


            if (!imageBase64) {

                throw new Error(
                    "OpenAI did not return an image."
                );

            }


            const filename =
                `ai-${Date.now()}.png`;


            const filePath =
                path.join(
                    aiResultsDir,
                    filename
                );


            fs.writeFileSync(
                filePath,

                Buffer.from(
                    imageBase64,
                    "base64"
                )

            );


            const imageUrl =
                `/ai-results/${filename}`;


            console.log(
                "AI wallpaper generated:",
                imageUrl
            );

            res.json({

                message:
                    "AI wallpaper generated successfully.",

                image_url:
                    imageUrl

            });


        } catch (error) {

            console.error(
                "AI generation error:",
                error
            );


            res
                .status(500)
                .json({

                    error:
                        error.message ||
                        "AI wallpaper generation failed."

                });

        }

    }
);


app.post(
    "/api/ai-edit",

    async (req, res) => {

        try {

            const {
                image_url,
                prompt
            } = req.body;


            if (!image_url) {

                return res
                    .status(400)
                    .json({

                        error:
                            "Original image is required."

                    });

            }


            if (!prompt) {

                return res
                    .status(400)
                    .json({

                        error:
                            "Editing prompt is required."

                    });

            }


            if (
                !process.env.OPENAI_API_KEY
            ) {

                return res
                    .status(500)
                    .json({

                        error:
                            "OpenAI API key is not configured."

                    });

            }


            console.log(
                "Getting original image..."
            );

            const imageBuffer =
                await getImageBuffer(
                    image_url
                );

            const imageType =
                detectImageType(
                    imageBuffer
                );


            if (!imageType) {

                throw new Error(
                    "Unsupported image format. Please use PNG, JPG, or WEBP."
                );

            }


            console.log(
                "Detected image type:",
                imageType.mime
            );

            const imageFile =
                await toFile(

                    imageBuffer,

                    `wallora-input.${imageType.extension}`,

                    {
                        type:
                            imageType.mime
                    }

                );


            console.log(
                "Sending image to OpenAI for editing..."
            );

            const result =
                await openai.images.edit({

                    model:
                        "gpt-image-2",

                    image:
                        imageFile,

                    prompt:
                        `Edit this wallpaper according to the user's request.

                        User request:
                        ${prompt}

                        Preserve the important subject
                        and overall composition unless
                        the user specifically asks to
                        change them.

                        Produce a high-quality wallpaper.

                        Do not add unnecessary text.
                        `

                });


            const imageBase64 =
                result.data?.[0]?.b64_json;


            if (!imageBase64) {

                throw new Error(
                    "OpenAI did not return an edited image."
                );

            }

            const filename =
                `ai-edit-${Date.now()}.png`;


            const filePath =
                path.join(
                    aiResultsDir,
                    filename
                );


            fs.writeFileSync(

                filePath,

                Buffer.from(
                    imageBase64,
                    "base64"
                )

            );


            const imageUrl =
                `/ai-results/${filename}`;


            console.log(
                "AI edit completed:",
                imageUrl
            );

            res.json({

                message:
                    "AI edit completed successfully.",

                image_url:
                    imageUrl

            });


        } catch (error) {

            console.error(
                "AI edit error:",
                error
            );


            res
                .status(500)
                .json({

                    error:
                        error.message ||
                        "AI image editing failed."

                });

        }

    }
);

app.post(
    "/api/publish-ai",

    async (req, res) => {

        try {

            const {
                image_url,
                title,
                category
            } = req.body;


            if (!image_url) {

                return res
                    .status(400)
                    .json({

                        error:
                            "AI image is required."

                    });

            }

            if (
                !image_url.startsWith(
                    "/ai-results/"
                )
            ) {

                return res
                    .status(400)
                    .json({

                        error:
                            "Invalid AI image."

                    });

            }


            const aiFilename =
                path.basename(
                    image_url
                );


            const aiFilePath =
                path.join(
                    aiResultsDir,
                    aiFilename
                );


            if (
                !fs.existsSync(
                    aiFilePath
                )
            ) {

                return res
                    .status(404)
                    .json({

                        error:
                            "AI image no longer exists."

                    });

            }

            const permanentFilename =
                `wallora-ai-${Date.now()}.png`;


            const permanentPath =
                path.join(
                    uploadsDir,
                    permanentFilename
                );

            fs.copyFileSync(

                aiFilePath,

                permanentPath

            );


            const imageUrl =
                `/uploads/${permanentFilename}`;

            const sql = `
                INSERT INTO wallpapers
                (title, category, image_url)
                VALUES (?, ?, ?)
            `;


            db.query(

                sql,

                [
                    title ||
                        "AI Wallpaper",

                    category ||
                        "AI",

                    imageUrl
                ],

                (err, result) => {

                    if (err) {

                        console.error(
                            "Database error:",
                            err
                        );

                        try {

                            fs.unlinkSync(
                                permanentPath
                            );

                        } catch (cleanupError) {

                            console.warn(
                                cleanupError.message
                            );

                        }


                        return res
                            .status(500)
                            .json({

                                error:
                                    "Failed to publish AI wallpaper."

                            });

                    }

                    try {

                        fs.unlinkSync(
                            aiFilePath
                        );

                    } catch (cleanupError) {

                        console.warn(
                            "Could not remove temporary AI image:",
                            cleanupError.message
                        );

                    }


                    console.log(
                        "AI wallpaper published:",
                        imageUrl
                    );


                    res.json({

                        message:
                            "AI wallpaper published successfully.",

                        id:
                            result.insertId,

                        image_url:
                            imageUrl

                    });

                }

            );


        } catch (error) {

            console.error(
                "AI publish error:",
                error
            );


            res
                .status(500)
                .json({

                    error:
                        error.message ||
                        "Failed to publish AI wallpaper."

                });

        }

    }
);

app.listen(

    PORT,

    () => {

        console.log(
            `Wallora is running at http://localhost:${PORT}`
        );

    }

);