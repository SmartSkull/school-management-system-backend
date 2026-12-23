# Florieren Backend - NestJS

Complete NestJS conversion of the PHP backend for Florieren Parklane International School.

## Features

- ✅ JWT Authentication (Student, Staff, Admin)
- ✅ Admin Dashboard & Management
- ✅ Staff Results & Attendance Management
- ✅ Student Portal (Results, Assignments, Library)
- ✅ CBT (Computer-Based Testing)
- ✅ Posts & Comments System
- ✅ Messaging System
- ✅ AI-Powered Book Game (OpenAI)
- ✅ File Uploads (Images, PDFs, Documents)

## Prerequisites

- Node.js 18+ and npm
- MySQL database (same as PHP version)

## Installation

1. **Install dependencies:**
   ```bash
   npm install
   ```

2. **Configure environment:**
   Edit `.env` file with your database credentials:
   ```env
   DB_HOST=localhost
   DB_PORT=3306
   DB_NAME=greakings
   DB_USER=root
   DB_PASS=
   
   JWT_SECRET=gka_jwt_secret_key_2024_secure_token
   OPENAI_API_KEY=your-openai-api-key
   ```

3. **Database:**
   Uses the same MySQL database as the PHP backend. No migration needed.

## Running the Application

### Development Mode (with auto-reload):
```bash
npm run start:dev
```

### Production Mode:
```bash
npm run build
npm run start:prod
```

The API will run on **http://localhost:3000**

## API Endpoints

### Authentication
- `POST /auth/student/login` - Student login
- `POST /auth/staff/login` - Staff login
- `POST /auth/admin/login` - Admin login
- `POST /auth/refresh` - Refresh token
- `GET /auth/me` - Get current user

### Admin Routes
- `GET /admin/dashboard` - Dashboard stats
- `GET /admin/students` - List students (with pagination, filters)
- `POST /admin/students` - Create student
- `POST /admin/students/verify` - Verify student
- `GET /admin/staff` - List staff
- `POST /admin/staff` - Create staff
- `GET /admin/results` - View all results
- `POST /admin/results/bulk-approve` - Approve multiple results
- And many more...

### Staff Routes
- `GET /staff/dashboard` - Staff dashboard
- `POST /staff/results` - Upload results (single or batch)
- `GET /staff/results` - View results
- `POST /staff/attendance` - Update attendance
- `POST /staff/assignments` - Create assignment
- `POST /staff/library` - Upload library document
- And more...

### Student Routes
- `GET /student/dashboard` - Student dashboard
- `GET /student/results` - View results (only if approved)
- `GET /student/assignments` - View assignments
- `GET /student/library` - View library
- `GET /student/cbt/tests` - Available CBT tests
- `POST /student/cbt/submit` - Submit CBT test
- `POST /student/bookgame/upload` - Upload document for AI questions
- And more...

### Public Routes
- `GET /health` - Health check
- `GET /public/sessions` - Get all sessions
- `GET /public/classes` - Get all classes
- `GET /public/posts` - Get public posts

## Project Structure

```
src/
├── admin/          # Admin module (dashboard, students, staff, results)
├── staff/          # Staff module (results, attendance, assignments)
├── student/        # Student module (results, library, CBT)
├── auth/           # Authentication (login, JWT)
├── cbt/            # Computer-Based Testing
├── posts/          # Posts & comments
├── messages/       # Messaging system
├── bookgame/       # AI-powered study tool
├── public/         # Public endpoints
├── database/       # Database service (MySQL)
├── common/         # Guards, decorators, utilities
└── main.ts         # Application entry point
```

## Key Differences from PHP

1. **TypeScript** instead of PHP
2. **Dependency Injection** - Services injected via constructor
3. **Decorators** - `@Controller()`, `@Get()`, `@UseGuards()`, etc.
4. **Guards** - JWT authentication via guards instead of middleware
5. **Async/Await** - All database operations are async
6. **Module System** - Each feature is a self-contained module

## Environment Variables

| Variable | Description | Default |
|----------|-------------|---------|
| `DB_HOST` | MySQL host | localhost |
| `DB_PORT` | MySQL port | 3306 |
| `DB_NAME` | Database name | greakings |
| `DB_USER` | Database user | root |
| `DB_PASS` | Database password | (empty) |
| `JWT_SECRET` | JWT secret key | gka_jwt_secret_key_2024_secure_token |
| `JWT_EXPIRY` | Token expiry | 86400 (24h) |
| `PORT` | Server port | 3000 |
| `OPENAI_API_KEY` | OpenAI API key | (required for bookgame) |
| `STUDENT_JWT_SECRET` | Signing secret for Smart Campus Student Hub JWTs (falls back to `${JWT_SECRET}_student`) | (required for student hub auth) |
| `AI_API_KEY` | Key for the question-extraction provider (see below) | (required for CBT document upload) |
| `AI_BASE_URL` | OpenAI-compatible API root | `https://openrouter.ai/api/v1` |
| `AI_MODEL` | Extraction model for PDFs and Word files | `qwen/qwen3.8-27b:free` |
| `AI_VISION_MODEL` | Extraction model for photos and scans — must accept images | `qwen/qwen3.8-27b:free` |

## AI Question Extraction

The CBT **Upload Questions** screen reads a paper and turns it into questions. Any
OpenAI-compatible provider works — only the key, base URL and model ids change.

This project runs on **OpenRouter**, whose free model variants need no paid plan:

1. Sign in at https://openrouter.ai
2. Create a key at https://openrouter.ai/settings/keys
3. Put it in `.env` as `AI_API_KEY`
4. Check the quota left at any time:

```bash
curl https://openrouter.ai/api/v1/key -H "Authorization: Bearer $AI_API_KEY"
```

Things worth knowing:

- Ids ending in `:free` are capped **per minute and per day**. The client retries a
  429 with backoff (honouring `Retry-After`), so a long paper crossing a per-minute
  limit still finishes — a daily cap needs a wait, or a different model. Buying any
  credits raises the daily ceiling.
- `AI_VISION_MODEL` must be vision-capable, because a scanned or photographed paper
  is sent to the model as an image. Filter https://openrouter.ai/models by
  **Input: Image** to list the ones that qualify.
- Only the key and the model ids change between providers. Swapping providers is a
  `.env` edit, not a code change.

### Provider options

| Provider | `AI_BASE_URL` | Notes |
|----------|---------------|-------|
| OpenRouter | `https://openrouter.ai/api/v1` | Free `:free` variants. No plan needed — what this project uses |
| Command Code | `https://api.commandcode.ai/provider/v1` | Needs a plan above **Go**: Go is the only plan without API access |
| OpenAI | `https://api.openai.com/v1` | Key from platform.openai.com |

## Testing

Test endpoints using:
- **Postman** or **Insomnia**
- **curl** commands
- Frontend application

Example login:
```bash
curl -X POST http://localhost:3000/auth/student/login \
  -H "Content-Type: application/json" \
  -d '{"name":"GKA240001","password":"password123"}'
```

## Deployment

1. Build the project:
   ```bash
   npm run build
   ```

2. Set environment to production in `.env`:
   ```env
   APP_ENV=production
   ```

3. Run with PM2 (recommended):
   ```bash
   npm install -g pm2
   pm2 start dist/main.js --name florieren-api
   pm2 save
   pm2 startup
   ```

## Support

For issues or questions, contact the development team.

---

**Built with NestJS** 🚀
