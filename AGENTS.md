# Krikbuzz Live - Project Information

## Tech Stack
- **Backend:** Node.js + Express + WebSocket (ws)
- **Frontend:** React + Vite + Tailwind CSS
- **Database:** SQLite (via better-sqlite3)
- **AI:** Groq SDK (for commentary, moderation, Q&A)
- **Auth:** JWT + bcrypt

## Build Commands

### Backend
```bash
cd backend
npm install
npm start          # Run server on port 3000
npm test           # Run Jest tests
```

### Frontend
```bash
cd frontend
npm install
npm run dev        # Run dev server on port 5173
npm run build      # Build for production
```

## Running the Application

1. Start backend: `cd backend && npm start`
2. Start frontend: `cd frontend && npm run dev`
3. Open http://localhost:5173

## Demo Match Setup

The demo match (id: `demo`) is auto-created in the database. To start the ball simulator:

1. Create a user via signup
2. Update the user's role to 'admin' in the database:
   ```sql
   UPDATE users SET role = 'admin' WHERE email = 'your@email.com';
   ```
3. Login as admin
4. Call `POST /api/matches/demo/simulate` with admin token
5. Balls will be generated every 3 seconds

## Environment Variables

Backend `.env` file:
```
PORT=3000
JWT_SECRET=krikbuzz-secret-key-change-in-production
GROQ_API_KEY=  # Optional - for AI features
```

## Test Coverage

- 20 Jest tests covering all API endpoints
- Tests for auth, matches, predictions, chat, ask, and admin routes
- Run with `npm test` in backend directory

## API Endpoints

- `GET /api/health` - Health check
- `POST /api/auth/signup` - User signup
- `POST /api/auth/login` - User login
- `GET /api/matches` - List all matches
- `GET /api/matches/:id/balls?since=<seq>` - Get balls incrementally
- `WS /ws?matchId=<id>&since=<seq>` - WebSocket for realtime updates
- `POST /api/matches/:id/predictions` - Submit prediction
- `GET /api/matches/:id/leaderboard` - Get leaderboard
- `POST /api/matches/:id/chat` - Send chat message
- `GET /api/matches/:id/chat` - Get chat messages
- `POST /api/matches/:id/ask` - Ask the match a question
- `POST /api/matches/:id/simulate` - Start simulation (admin only)
