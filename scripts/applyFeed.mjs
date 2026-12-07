// Writes public/data/apply-feed.json: a small list of open, US, clearly
// early-career software roles for the daily "apply to 10" checklist in
// pyforge, across every tech family (software, AI/data, security, IT). Target companies first, then other big companies, newest first.
import { readFileSync, writeFileSync } from 'node:fs';

const TARGETS = ['citadel', 'hudson river trading', 'jane street', 'meta', 'microsoft', 'amazon', 'google', 'netflix', 'apple', 'nvidia', 'openai', 'goldman sachs', 'jpmorgan', 'j.p. morgan', 'jp morgan'];
const US = /united states|\busa?\b|\bremote\b|,\s*(A[KLRZ]|C[AOT]|D[CE]|FL|GA|HI|I[ADLN]|K[SY]|LA|M[ADEINOST]|N[CDEHJMVY]|O[HKR]|PA|RI|S[CD]|T[NX]|UT|V[AT]|W[AIVY])\b/i;

function good(j) {
  if (j.status === 'closed' || j.verified === false) return false;
  // Roles with no new grad wording are kept only when their full posting was read, it asks for
  // under 2 years, and it matches the resume at 80% or more. These are mostly employer job board
  // roles that never reach the GitHub lists.
  if ((j.reviewState === 'needs_review' || j.eligibility === 'possibly_eligible') && !((j.fit?.score ?? 0) >= 80)) return false;
  if (j.eligibility === 'excluded') return false; // e.g. the posting requires 2+ years
  if (j.locationScope === 'International') return false;
  if (j.locationScope !== 'US' && !US.test(j.location ?? '')) return false;
  const t = j.title ?? '';
  // Too senior for a new grad: banks use "Associate" and "VP" for experienced hires.
  if (/\b(senior|sr\.?|staff|principal|lead|manager|director|vice president|vp|chief|head)\b|\b(II|III|IV)\b/i.test(t)) return false;
  if (/\bassociate\b/i.test(t) && /goldman|morgan|citi|bank of america|barclays|ubs|deutsche|wells fargo|jpmorgan|j\.p\./i.test(j.companyName ?? '')) return false;
  return Boolean(j.applyUrl);
}

const isTarget = (name) => TARGETS.some((t) => name.toLowerCase().includes(t));
const jobs = JSON.parse(readFileSync('public/data/jobs.json', 'utf8'));
const now = Date.now();
const feed = jobs.filter(good).map((j) => {
  const posted = j.postedAt ?? j.firstSeenAt;
  const tier = isTarget(j.companyName) ? 'target' : j.isTopCompany ? 'big' : 'other';
  const ageDays = Math.max(0, Math.floor((now - new Date(posted).getTime()) / 86_400_000));
  return { id: j.id, company: j.companyName, title: j.title, location: j.location, url: j.applyUrl, posted, ageDays, eligibility: j.eligibility, programType: j.programType, family: j.roleFamily ?? 'swe', jobType: j.jobType ?? (j.eligibility === 'internship' ? 'internship' : 'full_time'), isNJ: Boolean(j.isNJ), tier, found: j.firstSeenAt ?? null, postedKnown: Boolean(j.postedAt), onLists: j.sourceAdapter === 'community' ? true : j.onCommunityLists ?? null, direct: j.sourceAdapter !== 'community', agent: j.sourceAdapter === 'agent', levelUnclear: j.eligibility === 'possibly_eligible' || undefined, fit: j.fit ? { score: j.fit.score, missing: j.fit.missing, blockers: j.fit.blockers } : null };
});
// New Jersey and big companies first, then freshness (early applicants get read).
const boost = { target: 10, big: 5, other: 0 };
const score = (j) => j.ageDays - boost[j.tier] - (j.isNJ ? 12 : 0);
feed.sort((a, b) => score(a) - score(b));
writeFileSync('public/data/apply-feed.json', JSON.stringify({ generatedAt: new Date().toISOString(), jobs: feed }));
console.log(`apply-feed: ${feed.length} roles (${feed.filter((j) => j.jobType === 'internship').length} internships, ${feed.filter((j) => j.isNJ).length} in NJ, ${feed.filter((j) => j.tier === 'target').length} at target companies)`);
