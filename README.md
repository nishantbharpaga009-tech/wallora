# Wallora — Wallpapers at a Glance

Wallora is a modern full-stack wallpaper discovery, management and sharing platform inspired by Pinterest and Unsplash.

It allows users to explore, search, upload, download and share high-quality wallpapers through a clean and intuitive interface. Wallora also includes an AI wallpaper generation and editing interface, with AI backend integration under development.

## Preview

![Wallora Homepage](screenshots/homepage.png)

## Features

- Modern and responsive user interface
- Pinterest-inspired masonry layout
- Wallpaper discovery and browsing
- Category-based filtering
- Real-time wallpaper search
- Wallpaper uploading and downloading
- Wallpaper preview
- MySQL database integration
- Persistent wallpaper storage
- AI wallpaper generation interface
- AI-powered wallpaper editing interface
- Download and publish AI-generated wallpapers (in development)

## Technology Stack

| Technology | Purpose |
|---|---|
| HTML5 | Website structure |
| CSS3 | Styling and responsive design |
| JavaScript | Frontend functionality |
| Node.js | Backend runtime |
| Express.js | Server and REST APIs |
| MySQL | Database management |
| Multer | Image upload management |
| dotenv | Environment configuration |
| Git & GitHub | Version control |

## Project Structure

```text
wallora/
├── public/
│   └── index.html
├── screenshots/
│   └── homepage.png
├── uploads/
├── ai-results/
├── server.js
├── package.json
├── package-lock.json
├── .env
├── .gitignore
└── README.md
```

## AI Integration

Wallora aims to provide an integrated AI-powered
creative experience through two primary features:

### AI Wallpaper Generation

Generate entirely new wallpapers using natural
language prompts.

### AI Wallpaper Editing

Modify existing wallpapers using natural language
instructions without affecting the original image.

Users will be able to preview, download or publish
AI-generated results directly to the wallpaper gallery.

AI backend integration is currently under development.

## Security

- Environment variables for sensitive credentials
- Parameterized MySQL queries
- Separate image storage and database metadata
- Gitignore configuration for sensitive files
- API keys excluded from the repository

## Future Enhancements

- Local AI image generation
- Advanced AI wallpaper editing
- User authentication
- Personal profiles
- Wallpaper collections
- Personalized recommendations
- Advanced search filters
- Cloud image storage
- Public deployment

## Developer

**Nishant Bharpaga**

B.Tech — Computer Science and Engineering

Institute of Engineering & Technology,
Bhaddal Technical Campus, Ropar

Batch: 2023–2027

## Project Status

Active Development

---

Designed and developed by Nishant Bharpaga.

**Wallora — Discover. Create. Inspire.**
