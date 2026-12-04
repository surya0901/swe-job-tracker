import { describe, it, expect } from 'vitest'
import { classifyEligibility } from '../scripts/lib/eligibility.mjs'
const c = (d, title = 'Software Engineer') => classifyEligibility({ title, description: d }).category
describe('required years of experience', () => {
  it('excludes roles that require 2+ years', () => {
    expect(c('Basic Qualifications\n2+ years of professional software engineering experience')).toBe('excluded')
    expect(c('Minimum 2 years of job related experience required.', 'Software Engineer I- Java')).toBe('excluded')
    expect(c('Qualifications\nMasters graduates must have 2+ years of relevant work experience to qualify.')).toBe('excluded')
  })
  it('keeps ceilings, degree alternatives and preferred years', () => {
    expect(c('Typically requires a degree in STEM and less than 2 years prior relevant experience', 'Software Engineer I')).not.toBe('excluded')
    expect(c("Qualifications\nBachelor's degree, OR 3+ years of relevant work experience.")).not.toBe('excluded')
    expect(c('Preferred Qualifications\n3+ years of experience with Kubernetes')).not.toBe('excluded')
    expect(c('Minimum Qualifications\n2+ years of coding experience including school projects.', 'Software Engineer, New Grad')).not.toBe('excluded')
  })
})
