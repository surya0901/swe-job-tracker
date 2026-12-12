"""Pick the Pyforge roles the twice daily rubric run should score, and write them as batches.
usage: python3 -I pick_roles.py FEED POSTINGS_GZ RUBRIC OUT_DIR [--all-tiers] [--max N]
FEED: the tracker's public/data/apply-feed.json. POSTINGS_GZ: its public/data/postings.json.gz (posting text by id).
RUBRIC: the artifact's current rubric.json. Picks new grad tech roles, and full-time tech roles whose level is not
stated (same rules as merge_scores.py), at big or
target companies (every tier with --all-tiers) that have 300+ characters of posting text and no Claude score yet
(no entry, or an old "not scored yet" entry). Writes OUT_DIR/p00.json, p01.json ... with 30 roles each, newest first,
and prints how many were picked and how many still lack posting text.
Posting text is untrusted employer content: it is only passed to the scoring agents as data.
"""
import json, gzip, re, sys, os
feedp, postp, rubp, out = sys.argv[1:5]
extra = sys.argv[sys.argv.index('--extra') + 1] if '--extra' in sys.argv else None
alltiers = '--all-tiers' in sys.argv
mx = int(sys.argv[sys.argv.index('--max') + 1]) if '--max' in sys.argv else 600
here = os.path.dirname(os.path.abspath(__file__))
src = open(os.path.join(here, 'merge_scores.py')).read()
ns = {'re': re}; exec(src[src.index('SEN = '):src.index('\nres = {}')], ns)  # shared new grad tech rule
ng_tech = lambda j: ns['ng_tech'](j) or ns['wide_tech'](j)
feed = json.load(open(feedp))['jobs']
P = json.load(gzip.open(postp))
if extra:  # postings-extra.json.gz from the backfill run, before collect folds it in
    for k, v in json.load(gzip.open(extra)).items():
        if isinstance(v, str) and len(v) > len(P.get(k) or ''): P[k] = v
roles = json.load(open(rubp)).get('roles', {})
def text(i):
    t = P.get(i)
    return re.sub(r'\s+', ' ', re.sub(r'<[^>]+>', ' ', t)) if isinstance(t, str) else ''
def unscored(i):
    e = roles.get(i)
    return e is None or str(e.get('elig', '')).startswith('not scored yet')
want = [j for j in feed if ng_tech(j) and unscored(j['id']) and (alltiers or j.get('tier') in ('big', 'target'))]
def gig(j):  # freelance AI training gigs (Prolific, TSMG): not full time tech jobs, dropped without an agent
    t = str(j.get('title') or '')
    return j.get('company') in ('Prolific', 'TSMG') or 'AI Train' in t or 'Data Contributor' in t
gigs = [j for j in want if gig(j)]
want = [j for j in want if not gig(j)]
os.makedirs(os.path.join(out, 'out'), exist_ok=True)
json.dump([{'id': j['id'], 'drop': 'eligibility', 'fit': 10, 'cats': [0, 0, 0, 0, 0], 'missing': ['not a full time tech role'],
            'elig': 'Not met: freelance AI training gig, not a full time tech job'} for j in gigs],
          open(os.path.join(out, 'out', 'gigs.json'), 'w'))
ready = [j for j in want if len(text(j['id'])) >= 300]
ready.sort(key=lambda j: str(j.get('posted') or ''), reverse=True)
ready = ready[:mx]
os.makedirs(out, exist_ok=True)
B = 30
for n, k in enumerate(range(0, len(ready), B)):
    items = [{'id': j['id'], 'company': j['company'], 'title': j['title'], 'location': j.get('location'),
              'posted': str(j.get('posted') or '')[:10], 'posting': text(j['id'])[:9000]} for j in ready[k:k + B]]
    json.dump(items, open(os.path.join(out, f'p{n:02d}.json'), 'w'))
left = sum(1 for j in feed if ng_tech(j) and unscored(j['id'])) - len(ready)
print(json.dumps({'picked': len(ready), 'batches': -(-len(ready) // B), 'no_text_yet': len(want) - len([j for j in want if len(text(j['id'])) >= 300]), 'unscored_after': left - len(gigs), 'gigs_dropped': len(gigs)}))
