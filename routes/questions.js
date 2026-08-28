import { Router } from 'express'

const router = Router()

// Flash / Flash-Lite are the models that stay on Gemini's free tier.
// Double-check the exact current model name at https://ai.google.dev/gemini-api/docs/models
// before shipping — Google renames/retires these periodically.
const GEMINI_MODEL = 'gemini-3.5-flash'

const BRANCH_NAMES = {
  cse: 'Computer Science Engineering',
  ece: 'Electronics & Communication Engineering',
  ee: 'Electrical Engineering',
  agri: 'Agricultural Engineering',
  civil: 'Civil Engineering',
  mech: 'Mechanical Engineering',
}

const DOMAINS_BY_BRANCH = {
  cse: ['Data Structures', 'DBMS', 'Operating Systems', 'Computer Networks'],
  ece: ['Digital Electronics', 'Signals & Systems', 'Communication Systems', 'Microprocessors'],
  ee: ['Circuit Theory', 'Power Systems', 'Control Systems', 'Electrical Machines'],
  agri: ['Irrigation Engineering', 'Farm Machinery', 'Soil Science', 'Agricultural Processing'],
  civil: ['Structural Analysis', 'Geotechnical Engineering', 'Fluid Mechanics', 'Surveying'],
  mech: ['Thermodynamics', 'Fluid Mechanics', 'Manufacturing Processes', 'Machine Design'],
}

// ---------------------------------------------------------------------------
// Server-side cache — this matters MORE on a free tier, since your daily
// request quota is shared across every user of your app, not per-user.
// Caching each branch/domain combo means most visitors hit the cache instead
// of spending quota. In-memory here; swap for Redis if you run multiple
// server instances (see note at the bottom).
// ---------------------------------------------------------------------------
const cache = new Map()
const CACHE_TTL_MS = 1000 * 60 * 60 * 12 // 12 hours

function getCached(key) {
  const entry = cache.get(key)
  if (!entry) return null
  if (Date.now() - entry.timestamp > CACHE_TTL_MS) {
    cache.delete(key)
    return null
  }
  return entry.questions
}

function setCached(key, questions) {
  cache.set(key, { questions, timestamp: Date.now() })
}

router.post('/', async (req, res) => {
  const { branch, domain, limit = 10 } = req.body || {}

  if (!branch || !BRANCH_NAMES[branch]) {
    return res.status(400).json({ error: 'Unknown or missing branch.' })
  }
  const safeLimit = Math.min(Math.max(Number(limit) || 10, 1), 15)
  const validDomains = DOMAINS_BY_BRANCH[branch] || []
  if (domain && !validDomains.includes(domain)) {
    return res.status(400).json({ error: 'Unknown domain for this branch.' })
  }

  const cacheKey = `${branch}:${domain || 'mixed'}:${safeLimit}`
  const cached = getCached(cacheKey)
  if (cached) {
    return res.json({ questions: cached, cached: true })
  }

  const branchName = BRANCH_NAMES[branch]
  const topics = domain ? [domain] : validDomains
  const topicInstruction = domain
    ? `The topic is "${domain}" within ${branchName}.`
    : `Draw questions from a mix of these topics within ${branchName}: ${topics.join(', ')}.`

  const prompt = `Generate ${safeLimit} multiple-choice quiz questions for engineering students.
Branch: ${branchName}.
${topicInstruction}
Difficulty: a mix of Easy, Medium, and Hard.
Keep each explanation under 20 words.

Respond with ONLY a JSON array where each item has exactly this shape:
{
  "question": "string",
  "domain": "string (the specific topic this question belongs to)",
  "difficulty": "Easy" | "Medium" | "Hard",
  "options": ["string", "string", "string", "string"],
  "correctAnswer": 0,
  "explanation": "string"
}
"correctAnswer" is the zero-based index into "options" of the correct choice. Do not repeat questions.`

  try {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${process.env.GEMINI_API_KEY}`

    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          // Asks Gemini to return valid JSON directly — removes most of the
          // "strip markdown fences" cleanup you'd otherwise need.
          responseMimeType: 'application/json',
        },
      }),
    })

    if (!response.ok) {
      const detail = await response.text()
      console.error('Gemini API error:', response.status, detail)
      if (response.status === 429) {
        return res.status(429).json({ error: 'Free-tier quota reached. Please try again in a bit.' })
      }
      return res.status(502).json({ error: 'Unable to generate questions right now.' })
    }

    const data = await response.json()
    const text = data.candidates?.[0]?.content?.parts?.[0]?.text

    if (!text) {
      return res.status(502).json({ error: 'No questions were returned.' })
    }

    const cleaned = text.replace(/```json|```/g, '').trim()

    let parsed
    try {
      parsed = JSON.parse(cleaned)
    } catch {
      console.error('Failed to parse model output:', text)
      return res.status(502).json({ error: 'Received an unexpected response.' })
    }

    if (!Array.isArray(parsed) || parsed.length === 0) {
      return res.status(502).json({ error: 'No questions were generated.' })
    }

    const questions = parsed
      .filter((item) => item && Array.isArray(item.options) && item.options.length >= 2)
      .map((item, index) => ({
        id: `${branch}-${domain || 'mixed'}-${Date.now()}-${index}`,
        question: item.question,
        domain: item.domain || domain || 'Mixed',
        difficulty: item.difficulty || 'Medium',
        options: item.options,
        correctAnswer: item.correctAnswer,
        explanation: item.explanation || '',
      }))

    if (questions.length === 0) {
      return res.status(502).json({ error: 'No valid questions were generated.' })
    }

    setCached(cacheKey, questions)
    return res.json({ questions, cached: false })
  } catch (err) {
    console.error('Question generation failed:', err)
    return res.status(500).json({ error: 'Something went wrong generating questions.' })
  }
})

export default router

// ---------------------------------------------------------------------------
// Scaling past in-memory cache (multiple server instances / Redis):
//   import Redis from 'ioredis'
//   const redis = new Redis(process.env.REDIS_URL)
//   async function getCached(key) {
//     const raw = await redis.get(key)
//     return raw ? JSON.parse(raw) : null
//   }
//   async function setCached(key, questions) {
//     await redis.set(key, JSON.stringify(questions), 'EX', 60 * 60 * 12)
//   }
// (both callers above would need `await` added)
// ---------------------------------------------------------------------------
