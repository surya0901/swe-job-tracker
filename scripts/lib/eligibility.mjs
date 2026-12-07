// Documented, testable classification — title AND description (when
// available), context-aware rather than pure keyword matching. Two
// separate axes, deliberately not collapsed into one:
//   - softwareRelevance: is this a software/technical engineering role at
//     all? A rotational/TDP program can be welding, materials, finance,
//     etc. — "Engineering Development Program" alone is not evidence.
//   - eligibility category: rotational_tdp / explicit_new_grad /
//     entry_level / possibly_eligible / excluded — early-career fit.
// This is our own heuristic assessment, not a guarantee — reviewState
// flags what a human should double check rather than silently guessing.

// ---- software relevance -----------------------------------------------

const SOFTWARE_CORE_TITLE = [
  /software engineer/i,
  /\bswe\b/i,
  /\bsde\b/i,
  /software develop/i,
  /\bengineer,? software\b/i,
  /\bsoftware\b[^,|]{0,30}\b(engineer|developer|programmer)\b/i,
  // Not strictly adjacent — real titles look like "Backend/API Engineer"
  // or "Backend, Payments Engineer" as often as "Backend Engineer".
  /\b(backend|back-end|frontend|front-end|full[\s-]?stack|\bAPI\b|web|mobile|ios|android|game|embedded software|firmware)\b[^,|]{0,40}\b(engineer|developer)\b/i,
  /platform engineer/i,
  /infrastructure engineer/i,
  /site reliability|\bsre\b/i,
  /qa engineer|test engineer|sdet|quality assurance engineer|automation engineer/i,
  /\bprogrammer\b/i,
  /application(s)? (developer|engineer|programmer)/i,
  /(?<!business |real estate |land |talent |product |course |curriculum |content |sales |site )developer\b/i,
  /\b(devops|devsecops|cloud|systems software|solutions?|forward deployed|integration|implementation|production) engineer/i,
  /\bmember of technical staff\b|\bmts\b|\bamts\b/i,
  /\btechnology (associate|analyst|engineer)\b/i,
]

// AI / ML / data roles: the user wants these alongside software.
const AI_DATA_TITLE = [
  /machine learning|\bml\b|\bmlops\b/i,
  /\bai\b|artificial intelligence|\bgenai\b|\bllm\b|deep learning|computer vision|\bnlp\b/i,
  /data (engineer|scientist|science|platform|infrastructure)/i,
  /analytics engineer/i,
  /applied scien|research (engineer|scientist)/i,
  /\bquant(itative)? (developer|engineer|researcher)\b/i,
]

// Security engineering / analyst roles.
const SECURITY_TITLE = [/(cyber|information|application|cloud|network|product|offensive|detection)?\s*security (engineer|analyst|developer|associate)/i, /cybersecurity/i, /\binfosec\b/i, /penetration tester|\bsoc analyst\b/i]

// Technology-operations style roles: running and supporting production
// systems rather than writing product code. Deliberately limited to
// explicit IT/ops wording — a bare "Systems Engineer" is as likely to be
// aerospace as IT, so it is not matched here.
const TECH_OPS_TITLE = [
  /technology operations/i,
  /technical operations/i,
  /\btech ops\b/i,
  /\bit operations\b/i,
  /production (support|engineer)/i,
  /application support/i,
  /\bdevops\b/i,
  /(cloud|platform|infrastructure) operations/i,
  /(technical|technology) support engineer/i,
  /\brelease engineer/i,
  /systems administrator/i,
  /(technology|it) analyst/i,
  /\bnoc (engineer|analyst)\b/i,
  /\b(it|technology|technical|systems?) (business )?(systems )?analyst/i,
  /business systems analyst/i,
  /\bit (associate|specialist|engineer)\b/i,
  /network engineer|systems engineer,? (it|infrastructure|cloud)|database (administrator|engineer)|\bdba\b/i,
  /\bdigital technology\b|\bdigital & technology\b|\binformation technology\b/i,
  /\btechnology\b.*\b(program|rotation|graduate|analyst|associate)\b/i,
]

const PROGRAM_TITLE = [
  /rotational/i,
  /\btdp\b/i,
  /\bldp\b/i,
  /\beldp\b/i,
  /development program/i,
  /leadership program/i,
  /engineering (development|rotation|leadership)/i,
  /technology (development|leadership) program/i,
  // Year-stamped early-career programs: "[2027 EDGE Program]", "2027 Analyst Program"
  /\b20(2[6-9])\b[^|]{0,60}\bprogram(me)?\b/i,
  /\bprogram(me)?\b[^|]{0,60}\b20(2[6-9])\b/i,
  /\b(analyst|associate|graduate|early (career|talent)|emerging talent|campus) program(me)?\b/i,
]

const NON_SOFTWARE_DISCIPLINE = [
  /welding/i,
  /\bmaterials?\b/i,
  /mechanical engineer/i,
  /\belectrical engineer(?!ing.*software)/i,
  /civil engineer/i,
  /chemical engineer/i,
  /industrial engineer/i,
  /manufacturing engineer/i,
  /supply chain/i,
  /human resources|\bhr\b(?! systems)/i,
  /\bfinance\b.*(rotational|program)|(rotational|program).*\bfinance\b/i,
  /marketing.*(rotational|program)/i,
  /sales.*(rotational|program)/i,
  /operations.*(rotational|program)/i,
  /biomedical/i,
  /clinical/i,
  /nursing/i,
  /mechanical|hvac|plant engineer/i,
  /aerospace engineer(?!ing.*software)/i,
  /real estate/i,
  /field representative/i,
  /casting|foundry|machining/i,
  /experience design|\bUX design\b/i,
]

// Deliberately specific — a bare mention of "software", "API", or
// "database" anywhere in a description is far too common in generic
// corporate boilerplate ("our software powers millions of businesses")
// to prove THIS role is a software role. Every pattern here is either a
// named technology or an explicit software-track qualifier phrase.
const SOFTWARE_TRACK_EVIDENCE = [
  /application development/i,
  /software development/i,
  /\bcybersecurity\b/i,
  /data (science|engineering)/i,
  /programming languages?/i,
  /\bcoding\b/i,
  /\b(java|python|javascript|typescript|c\+\+|golang|kotlin|sql)\b/i,
  /\b(react|angular|node\.?js|django|spring boot|kubernetes|docker)\b/i,
  /develop(ing|s)? (software|applications|systems|platforms)/i,
  /full[\s-]?stack/i,
  /write (code|software)/i,
  /software engineering (team|role|position)/i,
]

function matchesAny(patterns, text) {
  return text ? patterns.some((re) => re.test(text)) : false
}

// Titles that mention AI, data, security or "developer" but are not technical
// jobs: sales, recruiting, AI training/annotation gigs, writers and so on.
const NON_TECH_ROLE = /\b(sales|account (executive|manager)|marketing|recruit(er|ing)|trainer|tutor|writer|annotat\w*|labell?er|customer success|attorney|counsel|paralegal|nurse|driver|accountant|teacher|instructor|lecturer|professor)\b/i

export function classifySoftwareRelevance({ title, description = '' }) {
  if (NON_TECH_ROLE.test(title) && !/software engineer|developer|data engineer/i.test(title)) {
    return { relevance: 'not_software', roleFamily: null, reason: 'Title names a non-technical function (sales, recruiting, training, writing...).' }
  }
  if (matchesAny(SOFTWARE_CORE_TITLE, title)) {
    return { relevance: 'confirmed', roleFamily: 'swe', reason: 'Title names a specific software engineering discipline.' }
  }

  if (matchesAny(AI_DATA_TITLE, title) && !matchesAny(NON_SOFTWARE_DISCIPLINE, title)) {
    return { relevance: 'confirmed', roleFamily: 'ai_data', reason: 'Title names an AI, machine learning or data discipline.' }
  }

  if (matchesAny(SECURITY_TITLE, title)) {
    return { relevance: 'confirmed', roleFamily: 'security', reason: 'Title names a security engineering or analyst discipline.' }
  }

  if (matchesAny(TECH_OPS_TITLE, title)) {
    return { relevance: 'confirmed', roleFamily: 'tech_ops', reason: 'Title names a technology-operations / production-support discipline.' }
  }

  if (matchesAny(PROGRAM_TITLE, title)) {
    if (matchesAny(NON_SOFTWARE_DISCIPLINE, title)) {
      return { relevance: 'not_software', roleFamily: null, reason: 'Title names a non-software discipline (e.g. welding, materials, mechanical).' }
    }
    if (matchesAny(SOFTWARE_TRACK_EVIDENCE, title) || matchesAny(SOFTWARE_TRACK_EVIDENCE, description) || /\b(technology|tech|digital|data|cyber|software)\b/i.test(title) || /\b(IT|AI)\b/.test(title)) {
      return { relevance: 'confirmed', roleFamily: 'swe', reason: 'Rotational/development program with an explicit software track.' }
    }
    if (matchesAny(NON_SOFTWARE_DISCIPLINE, description)) {
      return { relevance: 'not_software', roleFamily: null, reason: 'Description names a non-software discipline.' }
    }
    return {
      relevance: 'uncertain',
      roleFamily: 'swe',
      reason: 'Generic "development/rotational program" title with no explicit software-track evidence in the available text — program structure alone is not proof of software relevance.',
    }
  }

  // A completely generic title (no software-core term, no program
  // wording) is NOT confirmed as software-relevant purely from incidental
  // description boilerplate — corporate "about us" text routinely
  // mentions software/technology regardless of the role's actual
  // function (this was a real bug: sales and investigator titles at
  // software companies were passing as "confirmed" this way). A generic
  // title needs its OWN software-core wording to be included at all.
  return { relevance: 'not_software', roleFamily: null, reason: 'Title does not indicate a software/technical engineering role.' }
}

// ---- new-grad negation / redirect detection ----------------------------

const NEW_GRAD_MENTION = /(new grad|university grad|college grad|recent graduate|campus hire|early career)/i
const NEGATION_NEAR_APPLY =
  /(do not apply|does not apply|please do not apply|should not apply|not apply using this link|not eligible|not apply through this|cannot apply)/i
const REDIRECT_SIGNAL =
  /(apply (through|via|using) our (university|campus|new grad|early career)|visit our jobs page for (those|these) (specific )?postings|see our (new grad|university|campus) (careers|jobs) page|those (specific )?postings)/i

function splitSentences(text) {
  return text.split(/(?<=[.!?])\s+|\n+/).filter(Boolean)
}

// Finds a sentence that both mentions new grads/interns AND redirects or
// negates them — e.g. Stripe's "if you are ... new grad ... please do not
// apply using this link and visit our jobs page for those specific
// postings." A bare "new grad" keyword elsewhere in the posting must not
// override this.
function findExclusionClause(text) {
  if (!text) return null
  for (const sentence of splitSentences(text)) {
    if (NEW_GRAD_MENTION.test(sentence) && (NEGATION_NEAR_APPLY.test(sentence) || REDIRECT_SIGNAL.test(sentence))) {
      return sentence.trim().slice(0, 400)
    }
  }
  return null
}

// ---- required vs. preferred experience ---------------------------------

const YEARS_PATTERN = /(\d+)\+?\s*(?:-\s*\d+\s*)?(?:years?|yrs?)/i

// Returns { minYears, clauseText } for the strictest REQUIRED years
// mention, quoting the source's own wording rather than synthesizing a
// range — "minimum of 2 years" must be quoted as-is, never rewritten into
// an invented "0-2 years".
function findRequiredYearsClause(description) {
  if (!description) return null
  let strictest = null // every required line counts, so the largest requirement decides
  // Walk line by line so a "Preferred qualifications" section is skipped as a whole,
  // while "Basic/Minimum/Required qualifications" sections count even without the word "require".
  let inPreferred = false
  for (const rawLine of description.split(/\n+/)) {
    const line = rawLine.replace(/[\u2010-\u2015]/g, '-')
    const head = line.trim()
    if (/^(preferred|desired|bonus|nice to have|additional|plus)\b.{0,40}$/i.test(head) || /preferred (qualifications|skills|experience)\s*:?$/i.test(head)) { inPreferred = true; continue }
    if (/^(basic|minimum|required|requirements|qualifications|what you (need|bring)|you have|must have|who you are)\b.{0,40}$/i.test(head)) { inPreferred = false; continue }
    if (inPreferred) continue
    for (const clause of splitSentences(line)) {
      const match = clause.match(YEARS_PATTERN)
      if (!match) continue
      // "preferred" before or right at the years makes it optional. "2+ years ..., ideally in fintech"
      // only softens the domain, so a word after the years doesn't count.
      const upTo = clause.slice(0, (match.index ?? 0) + match[0].length + 40)
      if (/(preferred|nice to have|a plus|bonus|desired)/i.test(upTo) || /ideally|preferably/i.test(clause.slice(0, match.index ?? 0))) continue
      // Needs to be about the candidate's experience, not company history or benefits.
      if (!/(experience|exp\.|background|working (in|with|as)|professional)/i.test(clause)) continue
      if (/(company|founded|history|anniversary|vesting|benefit|tenure|401)/i.test(clause)) continue
      // "less than 2 years" is a ceiling, not a requirement.
      if (/(less than|under|up to|no more than|fewer than|maximum of)\s*\d/i.test(clause)) continue
      // "a degree OR 3 years" and "2 years ... or an advanced degree" are alternatives that a degree satisfies.
      if (/,?\s\bor\b\s*(?:a minimum of\s*|at least\s*|equivalent\s*)?\d+\+?\s*(?:-\s*\d+\s*)?(years?|yrs?)/i.test(clause) && /degree|bachelor|master/i.test(clause)) continue
      if (/\bor (an? )?(advanced|graduate|master'?s?|ms|phd)\b/i.test(clause)) continue
      const years = Number(match[1])
      if (years > 15) continue
      if (!strictest || years > strictest.minYears) strictest = { minYears: years, clauseText: clause.trim().slice(0, 300) }
    }
  }
  return strictest
}

const HARD_EXCLUDE_TITLE = [
  { re: /\b(part[\s-]?time|temporary|temp|contract(or)?|fixed[\s-]term|seasonal)\b/i, reason: 'Title indicates a part-time, temporary or contract role, not full-time.' },
  {
    re: /\b(senior|sr\.?|staff|principal|distinguished|lead|architect|fellow|chief)\b/i,
    reason: 'Title indicates a senior/lead-level role.',
  },
  { re: /\b(director|vp|vice president|head of)\b/i, reason: 'Title indicates a leadership/management role, not an IC engineering role.' },
  { re: /\bmanager\b/i, reason: 'Title indicates a management role.' },
  {
    re: /\b(?:[Ee]ngineer|[Dd]eveloper)\s*(?:II|III|IV|V|VI|2|3|4|5|6|7|8|9)\b/,
    reason: 'Title level indicator (II or higher / 2 or higher) indicates a non-entry level.',
  },
]

const ROTATIONAL_SIGNAL = PROGRAM_TITLE

// Internships and co-ops are tracked too, in their own section.
export const INTERNSHIP_TITLE = /\b(intern(ship)?s?|co-?op|summer (analyst|associate|engineer|program)|apprentice(ship)?|extern(ship)?)\b|\bsummer\b[^|]{0,20}\b20\d\d\b|\b20\d\d\b[^|]{0,6}\bsummer\b|\b(fall|spring|winter) 20\d\d\b/i
export const isInternshipTitle = (title) => INTERNSHIP_TITLE.test(title ?? '')

const NEW_GRAD_TITLE_SIGNAL = [/new grad/i, /university grad/i, /college grad/i, /class of \d{4}/i, /new college grad/i, /recent grad/i, /\bcampus\b/i, /early[\s-]?career/i, /early talent/i, /emerging talent/i, /graduate (program|scheme|hire|analyst|engineer|developer)/i, /\b20(2[6-9])\b/]

const NEW_GRAD_DESC_SIGNAL = [
  /new grad(uate)?/i,
  /class of \d{4}/i,
  /graduating (in |by )?\d{4}/i,
  /recent graduate/i,
  /currently pursuing a (bachelor|master|degree)/i,
  /early[\s-]?career/i,
  /early talent/i,
]

const ENTRY_LEVEL_TITLE_SIGNAL = [
  /\b(?:[Ee]ngineer|[Dd]eveloper|[Ss]cientist|[Aa]nalyst|[Pp]rogrammer)\s*I\b/,
  /\bassociate\b/i,
  /\bjunior\b/i,
  /\bentry[\s-]?level\b/i,
  /\b(engineer|developer)\s*1\b/i,
]

export function classifyEligibility({ title, description = '' }) {
  const softwareRelevance = classifySoftwareRelevance({ title, description })

  if (softwareRelevance.relevance === 'not_software') {
    return {
      category: 'excluded',
      softwareRelevance: 'not_software',
      roleFamily: null,
      reviewState: 'auto',
      evidence: [softwareRelevance.reason],
      excerpts: [],
    }
  }

  for (const { re, reason } of HARD_EXCLUDE_TITLE) {
    if (re.test(title)) {
      return {
        category: 'excluded',
        softwareRelevance: softwareRelevance.relevance,
      roleFamily: softwareRelevance.roleFamily,
        reviewState: 'auto',
        evidence: [reason],
        excerpts: [],
      }
    }
  }

  // Negative new-grad signals override any positive keyword match found
  // elsewhere in the same text — this is checked before anything that
  // would otherwise classify the posting as new-grad-friendly.
  const exclusionClause = findExclusionClause(description) ?? findExclusionClause(title)
  if (exclusionClause) {
    return {
      category: 'excluded',
      softwareRelevance: softwareRelevance.relevance,
      roleFamily: softwareRelevance.roleFamily,
      reviewState: 'auto',
      evidence: ['Posting explicitly redirects or excludes new grads/interns from applying via this listing (our assessment).'],
      excerpts: [exclusionClause],
    }
  }

  if (isInternshipTitle(title)) {
    return {
      category: 'internship',
      softwareRelevance: softwareRelevance.relevance,
      roleFamily: softwareRelevance.roleFamily,
      reviewState: softwareRelevance.relevance === 'uncertain' ? 'needs_review' : 'auto',
      evidence: ['Title indicates an internship or co-op (our assessment).'],
      excerpts: [],
    }
  }

  const requiredYears = findRequiredYearsClause(description)
  // Surya has internships and part-time roles but no full-time years, so 2+ required years rules a role out,
  // unless the title itself says new grad or early career.
  if (requiredYears && requiredYears.minYears >= 2 && !matchesAny(NEW_GRAD_TITLE_SIGNAL, title)) {
    return {
      category: 'excluded',
      softwareRelevance: softwareRelevance.relevance,
      roleFamily: softwareRelevance.roleFamily,
      reviewState: 'auto',
      evidence: ['Description requires experience beyond typical new-grad level (required, not preferred) — our assessment.'],
      excerpts: [requiredYears.clauseText],
    }
  }

  const reviewState = softwareRelevance.relevance === 'uncertain' ? 'needs_review' : 'auto'

  if (matchesAny(ROTATIONAL_SIGNAL, title)) {
    return {
      category: 'rotational_tdp',
      softwareRelevance: softwareRelevance.relevance,
      roleFamily: softwareRelevance.roleFamily,
      reviewState,
      evidence: ['Title matches a rotational/TDP/LDP program pattern (our assessment).'],
      excerpts: [],
    }
  }

  if (matchesAny(NEW_GRAD_TITLE_SIGNAL, title)) {
    return {
      category: 'explicit_new_grad',
      softwareRelevance: softwareRelevance.relevance,
      roleFamily: softwareRelevance.roleFamily,
      reviewState,
      evidence: ['Title explicitly says "new grad" (our assessment).'],
      excerpts: [],
    }
  }
  const descNewGradMatch = NEW_GRAD_DESC_SIGNAL.map((re) => description.match(re)).find(Boolean)
  if (descNewGradMatch) {
    return {
      category: 'explicit_new_grad',
      softwareRelevance: softwareRelevance.relevance,
      roleFamily: softwareRelevance.roleFamily,
      reviewState,
      evidence: ['Description accepts new grads (our assessment) — see excerpt.'],
      excerpts: [descNewGradMatch[0]],
    }
  }

  if (matchesAny(ENTRY_LEVEL_TITLE_SIGNAL, title)) {
    return {
      category: 'entry_level',
      softwareRelevance: softwareRelevance.relevance,
      roleFamily: softwareRelevance.roleFamily,
      reviewState,
      evidence: ['Title indicates an entry-level position (e.g. "Software Engineer I", "Associate") — our assessment.'],
      excerpts: [],
    }
  }
  if (requiredYears && requiredYears.minYears <= 1) {
    return {
      category: 'entry_level',
      softwareRelevance: softwareRelevance.relevance,
      roleFamily: softwareRelevance.roleFamily,
      reviewState,
      evidence: ['Description requires at most 1 year of experience — see excerpt for the source\'s exact wording.'],
      excerpts: [requiredYears.clauseText],
    }
  }

  return {
    category: 'possibly_eligible',
    softwareRelevance: softwareRelevance.relevance,
      roleFamily: softwareRelevance.roleFamily,
    reviewState: 'needs_review',
    evidence: [
      'Software-relevant role with no explicit new-grad, entry-level, or seniority signal in the available text — review requirements before applying (our assessment, not a guarantee).',
    ],
    excerpts: [],
  }
}

export { classifySoftwareRelevance as _classifySoftwareRelevance }

/** Cheap title-only check: could this posting survive classification? Used to
 * skip detail requests for titles that would be dropped anyway. */
export function titleWorthChecking(title) {
  if (!title) return false
  if (classifySoftwareRelevance({ title }).relevance === 'not_software') return false
  return !HARD_EXCLUDE_TITLE.some(({ re }) => re.test(title))
}
