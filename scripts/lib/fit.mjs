// Estimated ATS match between Surya's master profile and a job posting, 0 to 100.
//
// How it works, like an ATS keyword screen plus a recruiter's first pass:
//   1. Split the posting into required and preferred parts.
//   2. Find the skills each part names, from a dictionary of about 150 terms with synonyms.
//   3. Credit each skill by how well the profile backs it: 1 for project backed, 0.7 for listed only, 0 for missing.
//   4. Add role type fit (is this the kind of work he targets) and level fit (new grad or entry level).
//   5. Cap the score for hard blockers: a required language he does not have, or a degree he does not hold. An active
//      clearance is only noted, since he can get one.
// Postings that name almost no skills get a lower confidence and are scored mostly on role type.

import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const PROFILE = JSON.parse(readFileSync(path.join(here, '..', 'data', 'profile.json'), 'utf8'))

// skill id -> regex. Ids are the keys used in profile.json.
const SKILLS = {
  python: /\bpython\b/i, go: /\bgolang\b|\bgo\b(?=\s*(?:,|\/|\)|and\b|or\b|lang|language|programming|developer|services?|microservices?))|\(go\)/i,
  typescript: /\btypescript\b|\bts\b(?=\s*[,/)])/i, javascript: /\bjavascript\b|\bjs\b|\becmascript\b/i, sql: /\bsql\b|t-sql|pl\/sql/i,
  java: /\bjava\b(?!\s*script)/i, c: /(?<![a-z+#])c(?![+#a-z])(?=\s*(?:,|\/|\)|and\b|or\b|programming|language))/i,
  cpp: /c\+\+|\bcpp\b/i, csharp: /c#|\.net\b|\bdotnet\b|\basp\.net/i, rust: /\brust\b/i, kotlin: /\bkotlin\b/i, swift: /\bswift\b(?!ui)|\bswiftui\b/i,
  ruby: /\bruby\b|\brails\b/i, php: /\bphp\b|\blaravel\b/i, scala: /\bscala\b/i, r: /(?<![a-z])r(?=\s*(?:,|\/|\)|and\b|or\b|programming|language|studio))/i,
  matlab: /\bmatlab\b/i, perl: /\bperl\b/i, bash: /\bbash\b|\bshell script/i, html: /\bhtml5?\b/i, css: /\bcss3?\b|\btailwind\b|\bsass\b/i,
  react: /\breact(?:\.js|js)?\b(?!\s*native)/i, reactnative: /react native/i, angular: /\bangular\b/i, vue: /\bvue(?:\.js)?\b/i, nextjs: /\bnext\.?js\b/i,
  node: /\bnode(?:\.js|js)?\b/i, express: /\bexpress(?:\.js)?\b/i, fastapi: /\bfastapi\b/i, django: /\bdjango\b/i, flask: /\bflask\b/i,
  spring: /\bspring(?:\s*boot)?\b/i, electron: /\belectron\b/i, graphql: /\bgraphql\b/i, rest: /\brest(?:ful)?\b|\bapis?\b/i, grpc: /\bgrpc\b/i,
  microservices: /\bmicro-?services?\b/i, postgres: /\bpostgres(?:ql)?\b/i, mysql: /\bmysql\b/i, mongodb: /\bmongo(?:db)?\b/i, dynamodb: /\bdynamodb\b/i,
  redis: /\bredis\b/i, oracle_db: /\boracle (?:database|db|sql)\b/i, sqlserver: /\bsql server\b|\bmssql\b/i, nosql: /\bnosql\b/i, supabase: /\bsupabase\b/i,
  vectordb: /\bvector (?:database|db|search|store)s?\b|\bpgvector\b|\bpinecone\b|\bweaviate\b|\bfaiss\b/i,
  aws: /\baws\b|amazon web services|\blambda\b|\bec2\b|\bs3\b/i, azure: /\bazure\b/i, gcp: /\bgcp\b|google cloud/i,
  docker: /\bdocker\b|\bcontaineri[sz]/i, kubernetes: /\bkubernetes\b|\bk8s\b|\beks\b|\baks\b|\bgke\b|\bopenshift\b/i, terraform: /\bterraform\b|infrastructure as code|\biac\b/i,
  cicd: /\bci\s*\/\s*cd\b|continuous (?:integration|delivery|deployment)|github actions|jenkins|gitlab ci/i, git: /\bgit\b|\bgithub\b|\bgitlab\b/i, linux: /\blinux\b|\bunix\b/i,
  kafka: /\bkafka\b/i, spark: /\bspark\b|\bpyspark\b|\bdatabricks\b/i, airflow: /\bairflow\b/i, snowflake: /\bsnowflake\b/i, dbt: /\bdbt\b/i, hadoop: /\bhadoop\b|\bhive\b/i,
  etl: /\betl\b|\belt\b|data pipelines?/i, pandas: /\bpandas\b/i, numpy: /\bnumpy\b/i, tableau: /\btableau\b|\bpower ?bi\b|\blooker\b/i,
  ml: /machine learning|\bml\b/i, dl: /deep learning|neural networks?/i, pytorch: /\bpytorch\b|\btorch\b/i, tensorflow: /\btensorflow\b|\bkeras\b/i, sklearn: /scikit-learn|\bsklearn\b/i,
  llm: /\bllms?\b|large language models?|generative ai|\bgenai\b|\bgpt\b|\bclaude\b|\bgemini\b|foundation models?/i, rag: /\brag\b|retrieval[- ]augmented/i,
  agents: /\bai agents?\b|\bagentic\b|multi-agent/i, langchain: /\blangchain\b|\blanggraph\b|\bllamaindex\b/i, nlp: /\bnlp\b|natural language processing/i,
  cv: /computer vision|\bopencv\b|image processing/i, mlops: /\bmlops\b|model deployment|model serving/i, cuda: /\bcuda\b|gpu programming/i,
  testing: /unit test|integration test|test automation|automated test|\bpytest\b|\bjunit\b|\bqa\b|test cases?/i, selenium: /\bselenium\b|\bcypress\b|\bplaywright\b/i,
  agile: /\bagile\b|\bscrum\b|\bkanban\b/i, jira: /\bjira\b/i, security: /cyber ?security|information security|\bsiem\b|vulnerabilit|penetration test|threat/i,
  networking: /\btcp\/ip\b|\bnetworking\b|\bdns\b|\bvpn\b|\bfirewall/i, activedirectory: /active directory|\bldap\b|\biam\b|identity and access/i,
  itsupport: /help ?desk|service ?desk|troubleshoot|technical support|it support/i, servicenow: /\bservicenow\b/i, salesforce: /\bsalesforce\b|\bapex\b/i, sap: /\bsap\b/i,
  distributed: /distributed systems?|scalab|high availability|concurrency|multithread/i, dsa: /data structures|algorithms/i, oop: /object[- ]oriented|\boop\b/i,
  systemdesign: /system design|software architecture|design patterns/i, embedded: /\bembedded\b|\bfirmware\b|\brtos\b|microcontroller/i, fpga: /\bfpga\b|\bverilog\b|\bvhdl\b/i,
  mobile: /\bios\b|\bandroid\b|mobile (?:app|development)/i, frontend: /front-?end|\bui\b|user interface/i, backend: /back-?end|server-?side/i, fullstack: /full[- ]?stack/i,
  data_modeling: /data model|schema design|database design/i, geospatial: /geospatial|\bgis\b/i, observability: /observability|monitoring|logging|prometheus|grafana|datadog|splunk/i,
}

// Languages that, when required, usually decide the screen on their own.
const HARD_LANGS = new Set(['cpp', 'csharp', 'rust', 'kotlin', 'swift', 'ruby', 'php', 'scala', 'r', 'matlab', 'perl'])
const ROLE_FIT = [
  [/software (?:engineer|developer|development)|\bswe\b|\bsde\b|developer|programmer|full[- ]?stack|back[- ]?end|front[- ]?end|platform engineer|application (?:engineer|developer)/i, 15],
  [/machine learning|\bml\b|\bai\b|artificial intelligence|data engineer|data scien|analytics engineer|research engineer|applied scien/i, 14],
  [/cloud|devops|site reliability|\bsre\b|infrastructure|systems engineer/i, 12],
  [/quality|\bqa\b|test|sdet/i, 11],
  [/technology (?:analyst|associate|program)|rotational|development program|\btdp\b|\bldp\b|analyst program/i, 12],
  [/security|cyber/i, 9],
  [/it |technical support|help ?desk|systems analyst|applications? analyst|solutions/i, 9],
  [/data analyst|business analyst|business intelligence/i, 7],
]
const LEVEL_GOOD = /new grad|new college grad|graduate|university|early career|entry[- ]level|junior|associate|\bi\b(?!\w)|\b1\b|intern|co-?op|apprentice|rotational|program|2026|2027/i
const LEVEL_BAD = /\bsenior\b|\bsr\.?\b|\bstaff\b|\bprincipal\b|\blead\b|\bmanager\b|\bdirector\b|\b(ii|iii|iv|2|3)\b/i

function splitSections(text) {
  // Required = everything outside a preferred/bonus section. Preferred = lines under such headings or lines that say "preferred".
  const req = [], pref = []
  let inPref = false
  for (const raw of String(text).split(/\n+/)) {
    const line = raw.trim()
    if (!line) continue
    const head = line.toLowerCase().replace(/[:*#]+/g, '').trim()
    if (head.length < 60 && /^(preferred|desired|bonus|nice to have|nice-to-have|pluses|additional|plus|it would be great|ideally)/.test(head)) { inPref = true; continue }
    if (head.length < 60 && /^(requirements|qualifications|basic qualifications|minimum qualifications|required|what you('|’)ll need|what we('|’)re looking for|must have|you have|about you|responsibilities|what you('|’)ll do)/.test(head)) { inPref = false }
    if (inPref || /\b(preferred|nice to have|a plus|bonus|ideally|desired)\b/i.test(line)) pref.push(line)
    else req.push(line)
  }
  return { req: req.join('\n'), pref: pref.join('\n') }
}

const find = (text) => Object.entries(SKILLS).filter(([, re]) => re.test(text)).map(([k]) => k)
const credit = (k) => (PROFILE.strong.includes(k) ? 1 : PROFILE.listed.includes(k) ? 0.7 : 0)

const OR_LINE = /\b(one or more of|one of|at least one|such as|e\.g\.|for example|or similar|or equivalent|any of|like|including|or)\b/i

/** Skills named in a block of text. A line that offers a choice ("one of Java, C++ or Python") becomes one group
 *  that is satisfied by the best skill he has in it, so a list of alternatives is not read as all required. */
function units(block) {
  const out = [], seen = new Set()
  for (const line of block.split(/\n+/)) {
    const ks = find(line).filter((k) => !seen.has(k))
    if (!ks.length) continue
    ks.forEach((k) => seen.add(k))
    if (ks.length >= 2 && OR_LINE.test(line)) out.push(ks)
    else ks.forEach((k) => out.push([k]))
  }
  return out
}

/** Score a posting. Returns null when there is no usable text. */
export function scoreFit({ title = '', text = '' }) {
  if (!text || text.length < 300) return null
  const { req, pref } = splitSections(text)
  const reqU = units(`${title}\n${req}`)
  const reqFlat = new Set(reqU.flat())
  const prefU = units(pref).map((g) => g.filter((k) => !reqFlat.has(k))).filter((g) => g.length)
  // Generic words (rest, testing, git...) matter less than named technologies.
  const GENERIC = ['rest', 'git', 'agile', 'dsa', 'oop', 'testing', 'frontend', 'backend', 'linux', 'ml', 'distributed', 'systemdesign', 'itsupport', 'observability']
  const w = (g) => (g.every((k) => GENERIC.includes(k)) ? 0.5 : 1)
  const best = (g) => Math.max(...g.map(credit))
  const cov = (us, dflt) => (us.length ? us.reduce((a, g) => a + best(g) * w(g), 0) / us.reduce((a, g) => a + w(g), 0) : dflt)
  const reqCov = cov(reqU, 0.6)
  const prefCov = cov(prefU, 0.7)
  const reqSkills = [...reqFlat]
  const prefSkills = prefU.flat()
  const missingUnits = reqU.filter((g) => best(g) === 0)
  const confident = reqSkills.length + prefSkills.length >= 3

  let role = 6
  for (const [re, pts] of ROLE_FIT) if (re.test(title)) { role = pts; break }
  const level = LEVEL_BAD.test(title) ? 2 : LEVEL_GOOD.test(title) || /new grad|recent graduate|entry[- ]level|0-?[12] years|no (?:prior )?experience/i.test(text) ? 10 : 6
  const degree = /\b(computer (?:science|engineering)|software engineering|electrical engineering|engineering|stem|technical field|related field)\b/i.test(text) || !/\bdegree\b/i.test(text) ? 5 : 2

  let score = Math.round(reqCov * 55 + prefCov * 15 + role + level + degree)
  const blockers = []
  const missingHard = missingUnits.filter((g) => g.length === 1 && HARD_LANGS.has(g[0])).map((g) => g[0])
  if (missingHard.length) { score = Math.min(score, 62); blockers.push(`requires ${missingHard.join(', ')}`) }
  if (/(active|current)\s+(?:ts\/sci|top secret|secret|security)\s+clearance|clearance (?:is )?required|must (?:have|hold|possess) an? (?:active )?(?:ts|secret|security clearance)/i.test(text)) { blockers.push('active clearance required') } // His rule (Dec 9): he can get one, so clearance never lowers or drops a role.
  if (/\bph\.?d\.?\b (?:is )?required|must have a ph\.?d|ph\.?d\.? in .{0,40} required/i.test(text)) { score = Math.min(score, 50); blockers.push('PhD required') }
  if (/(us|u\.s\.) citizenship (?:is )?required|must be a (?:us|u\.s\.) citizen/i.test(text)) { /* he is a citizen: fine */ }

  // Few named skills: little for an ATS to match either way, so lean on role type and level.
  if (!confident) score = Math.min(score, 60 + role + level)

  return {
    score: Math.max(0, Math.min(100, score)),
    have: [...reqSkills, ...prefSkills].filter((k) => credit(k) > 0).slice(0, 12),
    missing: missingUnits.map((g) => g.join(' or ')).slice(0, 8),
    missingPreferred: prefU.filter((g) => best(g) === 0).map((g) => g.join(' or ')).slice(0, 6),
    blockers,
    confident,
  }
}
