import { test, expect } from 'vitest'
const assert = { ok: (v, m) => expect(v, m).toBeTruthy(), equal: (a, b) => expect(a).toBe(b) }
import { scoreFit } from '../scripts/lib/fit.mjs'

const pad = (s) => `${s}\n${'We build software for customers across the country and value curiosity. '.repeat(6)}`

test('strong match: Python, React, SQL, AWS new grad role scores 80+', () => {
  const f = scoreFit({ title: 'Software Engineer, New Grad 2027', text: pad('Requirements:\nBachelor\'s or Master\'s in Computer Science\nExperience with Python, TypeScript and React\nSQL and PostgreSQL\nAWS, Docker, CI/CD\nPreferred:\nExperience with LLMs or RAG') })
  assert.ok(f.score >= 80, `got ${f.score}`)
})

test('required C++ caps the score below 80', () => {
  const f = scoreFit({ title: 'Software Engineer', text: pad('Requirements:\nStrong C++ programming skills\nLinux\nData structures and algorithms') })
  assert.ok(f.score < 80, `got ${f.score}`)
  assert.ok(f.blockers.some((b) => b.includes('cpp')))
})

test('a list of alternatives is satisfied by one language he has', () => {
  const f = scoreFit({ title: 'Software Development Engineer', text: pad('Basic qualifications:\nExperience in at least one modern language such as Java, C++, C#, Python or Ruby\nComputer science fundamentals in data structures and algorithms\nAWS') })
  assert.ok(f.score >= 80, `got ${f.score}`)
  assert.equal(f.blockers.length, 0)
})

test('active clearance is noted but never lowers the score', () => {
  const f = scoreFit({ title: 'Software Engineer', text: pad('Requirements:\nPython, Java\nActive TS/SCI security clearance required') })
  assert.ok(f.blockers.includes('active clearance required'))
  assert.ok(f.score > 55, `got ${f.score}`)
})

test('missing preferred skills cost less than missing required ones', () => {
  const req = scoreFit({ title: 'Data Engineer', text: pad('Requirements:\nSpark, Kafka, Airflow, Snowflake\nPython') })
  const pref = scoreFit({ title: 'Data Engineer', text: pad('Requirements:\nPython, SQL\nPreferred:\nSpark, Kafka, Airflow, Snowflake') })
  assert.ok(pref.score > req.score)
})

test('no text means no score', () => {
  assert.equal(scoreFit({ title: 'Software Engineer', text: '' }), null)
})
