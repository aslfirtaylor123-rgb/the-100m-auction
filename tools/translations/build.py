# Builds public/site/lang/*.js from the translation lists in this folder.
# Each line of t1-t6.txt is: number¦Spanish¦French¦German¦Italian¦Portuguese
# The number matches the English text at that position in final_keys.json (plus the extras below).
# Run:  python tools/translations/build.py
import json, re, os
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, '..', '..', 'public', 'site', 'lang')
os.chdir(HERE)
keys = json.load(open('final_keys.json'))
extras = ['goalkeeper','right-back','centre-back','left-back','midfielder','right winger','striker','left winger','right wing-back','left wing-back','defender',
 'goalkeepers','right-backs','centre-backs','left-backs','midfielders','right wingers','strikers','left wingers','right wing-backs','left wing-backs','defenders',
 'Goalkeeper','Right-back','Centre-back','Left-back','Striker', '{1}/{2} · spent {3} · {4} left', '{1} · spent {2} · {3} left', '{1} · {2}s', 'YOU',
 'Support us', 'Support the site', 'Keep the games free and the server running. Every coffee helps.', 'Chip in',
 'Enjoyed it? Help keep the games free', 'If you choose to support us, the payment is handled by Ko-fi or Buy Me a Coffee. We never see your card details.']
keys = keys + extras
assert len(keys) == 707, len(keys)
LANGS = ['es','fr','de','it','pt']
tr = {}
for f in ['t1.txt','t2.txt','t3.txt','t4.txt','t5.txt','t6.txt']:
    for ln, line in enumerate(open(f, encoding='utf-8'), 1):
        line = line.rstrip('\n')
        if not line.strip(): continue
        parts = line.split('¦')
        assert len(parts) == 6, (f, ln, len(parts), line[:80])
        i = int(parts[0]); assert i not in tr, ('dup', i)
        tr[i] = parts[1:]
# fixes worked out while translating: "X hasn't / X and Y haven't" + "{1} tapped I'm ready…"
tr[173] = ['{1} no ha', "{1} n'a pas", '{1} hat nicht', '{1} non ha', '{1} não']
tr[174] = ['{1} y {2} no han', "{1} et {2} n'ont pas", '{1} und {2} haben nicht', '{1} e {2} non hanno', '{1} e {2} não']
tr[175][4] = '{1} tocou em Estou pronto e não vai jogar. As vagas fecham ao começar. Começar mesmo assim?'
tr[237][0] = 'Cada once juega contra los demás dos veces, ida y vuelta: {1} partidos, simulados según {2} y las formaciones. {3}'
tr[237][1] = "Chaque équipe affronte les autres deux fois, aller et retour : {1} matchs, simulés d'après {2} et les schémas. {3}"
tr[237][4] = 'Cada time joga duas vezes contra os outros, ida e volta: {1} jogos, simulados com base em {2} e nas formações. {3}'
tr[233][0] = 'las valoraciones de leyenda'; tr[234][0] = 'la forma en FPL'
tr[233][1] = 'les notes de légende'; tr[234][1] = 'la forme FPL'
missing = [i for i in range(len(keys)) if i not in tr]
assert not missing, missing
problems = 0
for i, k in enumerate(keys):
    kp = set(re.findall(r'\{\d+\}', k))
    for li, v in enumerate(tr[i]):
        vp = set(re.findall(r'\{\d+\}', v))
        if not vp <= kp:
            print('PLACEHOLDER', i, LANGS[li], k, '=>', v); problems += 1
assert problems == 0
os.makedirs(OUT, exist_ok=True)
for li, code in enumerate(LANGS):
    vals = [tr[i][li] for i in range(len(keys))]
    body = 'window.FGH_DICT = ' + json.dumps({'lang': code, 'keys': keys, 'values': vals}, ensure_ascii=False, separators=(',', ':')) + ';\n'
    open(os.path.join(OUT, f'{code}.js'), 'w', encoding='utf-8').write('// ' + code + ' translations for Football Game Hub (generated: edit the source lists, not this file)\n' + body)
print('ok', len(keys), 'strings x', len(LANGS), 'languages')
