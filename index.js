import 'dotenv/config'
import express from 'express'
import cors from 'cors'
import rateLimit from 'express-rate-limit'
import questionsRouter from './routes/questions.js'

const app = express()

app.use(express.json())

// Only your frontend's origin can call this API — the browser enforces this,
// so it stops other sites from piggybacking on your Anthropic quota.
app.use(
  cors({
    origin: process.env.ALLOWED_ORIGIN || 'http://localhost:5173',
  }),
)

// Cost control: cap how many quiz-generation requests one IP can make.
// On a free-tier key, your daily request quota is shared across every user
// of your app — so this per-IP limit is a secondary guard, not the main one.
// The real safety net is server-side caching in routes/questions.js: once a
// branch/domain has been generated once, later requests hit the cache and
// don't touch Gemini's quota at all.
const questionsLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 15, // 15 quiz starts per IP per 15 minutes
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many quiz requests. Please wait a few minutes and try again.' },
})

app.use('/api/questions', questionsLimiter, questionsRouter)

app.get('/health', (req, res) => res.json({ ok: true }))

const port = process.env.PORT || 3001
app.listen(port, () => {
  console.log(`EngiQuiz API listening on port ${port}`)
})
