"""Merge Claude rubric results into Pyforge's rubric.json.
usage: python3 -I merge_scores.py RUBRIC_IN FEED RESULTS_GLOB RUBRIC_OUT [UNSCORED_COUNT]
RESULTS files: JSON arrays of {id, drop, fit, missing, elig} from the scoring agents (later files win).
Rules (Surya's words): new grad tech roles show at 80+, all other roles need 85+, roles that need 1+ years
or fail a hard requirement stay hidden, clearance never drops a role. Every role scored is written, so a
hidden one never comes back as "not scored yet".
"""
import json, glob, sys, re, datetime
src, feedp, pat, outp = sys.argv[1:5]
d = json.load(open(src)); roles = d.get('roles', {})
feed = {j['id']: j for j in json.load(open(feedp))['jobs']}
SEN = re.compile(r"senior|\bsr\b|staff|\blead\b|principal|manager|director|\b(ii|iii|iv|2|3)\b|architect|head of|postdoc|phd|research scientist|scientist - |faculty|professor", re.I)
ROT = re.compile(r"rotation|development program|leadership program|graduate program|associate program|analyst program|early talent", re.I)
TECH = re.compile(r"software|\bswe\b|\bsde\b|developer|full[ -]?stack|back[ -]?end|front[ -]?end|engineer|forward[ -]deployed|\bfde\b|application|technology|technical|\bit\b|tech ops|operations|data|machine learning|\bml\b|\bai\b|cloud|devops|\bsre\b|reliability|security|cyber|platform|systems|solutions|infrastructure|network|analyst", re.I)
NEG = re.compile(r"vocational|nurse|teacher|sales|marketing|recruit|account executive|gtm", re.I)
def ng_tech(j):
    t = j.get('title') or ''
    if (j.get('jobType') or 'full_time') != 'full_time' or j.get('eligibility') not in ('explicit_new_grad', 'entry_level', 'rotational_tdp'): return False
    rot = j.get('programType') == 'Rotational' or j.get('eligibility') == 'rotational_tdp' or bool(ROT.search(t))
    if SEN.search(t) and not rot: return False
    return (rot or bool(TECH.search(t))) and not NEG.search(t)
def wide_tech(j):
    # Full-time tech roles whose level the lists don't state ("Software Engineer", "Data Analyst"). The rubric
    # drops any that need 1+ years, so the ones left are open to new grads and get the new grad bar.
    t = j.get('title') or ''
    if (j.get('jobType') or 'full_time') != 'full_time' or j.get('eligibility') != 'possibly_eligible': return False
    return bool(TECH.search(t)) and not SEN.search(t) and not NEG.search(t)
res = {}
for f in sorted(glob.glob(pat)):
    for r in json.load(open(f)):
        if isinstance(r, dict) and r.get('id'): res[r['id']] = r
today = datetime.date.today().isoformat()
n = {'scored': 0, 'shown80': 0, 'shown85': 0, 'years': 0, 'eligibility': 0, 'unreadable': 0, 'below': 0}
for k, r in res.items():
    fit = r.get('fit') if isinstance(r.get('fit'), (int, float)) else None
    drop = r.get('drop') if r.get('drop') in ('years', 'eligibility', 'unreadable') else None
    elig = str(r.get('elig') or '')[:140]
    e = {'fit': None if drop else (int(round(fit)) if fit is not None else None), 'missing': [str(m)[:60] for m in (r.get('missing') or [])][:3], 'elig': elig, 'at': today}
    if fit is not None: e['score'] = int(round(fit))
    if drop: e['drop'] = drop
    j = feed.get(k) or {}
    ng = ng_tech(j) or wide_tech(j)
    if drop == 'unreadable' and ng: e['show'] = True; e['elig'] = 'requirements not readable'
    elif not drop and e['fit'] is not None and e['fit'] >= (80 if ng else 85): e['show'] = True
    roles[k] = e
    n['scored'] += 1
    if drop: n[drop] += 1
    elif e.get('show'): n['shown85' if e['fit'] >= 85 else 'shown80'] += 1
    else: n['below'] += 1
# Without a count, count the new grad tech roles in the feed that still have no Claude score.
left = int(sys.argv[5]) if len(sys.argv) > 5 else sum(1 for i, j in feed.items() if (ng_tech(j) or wide_tech(j)) and (i not in roles or str(roles[i].get('elig', '')).startswith('not scored yet')))
kept = sum(1 for v in roles.values() if v.get('fit') is not None and (v['fit'] >= 85 or v.get('show')))
d.update({'at': datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'), 'roles': roles,
          'progress': {'checked': len(roles), 'total': len(roles) + left, 'kept': kept, 'shown': kept}})
json.dump(d, open(outp, 'w'), separators=(',', ':'))
print(json.dumps(n))
