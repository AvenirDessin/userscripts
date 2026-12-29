"""Build slots/slot-NN.user.js from scripts/ and slots.json, then the two import packs.

A slot's @version is the build time (YYYY.MM.DD.HHMM) and only changes when the
slot's content changes. Run from the repo root: python3 tools/build.py
"""
import base64
import datetime
import json
import re
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RAW = 'https://raw.githubusercontent.com/AvenirDessin/userscripts/main/slots'
NS = 'https://github.com/AvenirDessin/userscripts'
SLOTS = 20
STAMP = datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=2))).strftime('%Y.%m.%d.%H%M')

OPTIONS = {
    'check_for_updates': True, 'user_modified': None, 'comment': None,
    'compatopts_for_requires': True, 'compat_wrappedjsobject': False, 'compat_metadata': False,
    'compat_foreach': False, 'compat_powerful_this': None, 'sandbox': None, 'noframes': None,
    'unwrap': None, 'run_at': None, 'run_in': None, 'tags': [],
    'override': {'use_includes': [], 'merge_includes': True, 'use_matches': [], 'merge_matches': True,
                 'use_excludes': [], 'merge_excludes': True, 'use_connects': [], 'merge_connects': True,
                 'use_blockers': []},
}

HEADER_RE = re.compile(r'// ==UserScript==.*?// ==/UserScript==', re.S)


def meta_lines(header):
    return header.split('\n')[1:-1]


def stub(n):
    return '\n'.join([
        '// ==UserScript==',
        f'// @name         Empty Slot {n}',
        '// @description  Empty slot. Filled from the repo when a script is assigned to it.',
        '// @match        https://slot.invalid/*',
        '// @grant        none',
        '// ==/UserScript==',
        '',
    ])


def to_slot(source, n):
    """Give a script its slot identity: namespace, update URLs, and the script's own version as a comment."""
    source = source.lstrip('\ufeff')
    header = HEADER_RE.search(source).group(0)
    lines = meta_lines(header)
    own_version = next((re.split(r'\s+', l.strip(), maxsplit=2)[2] for l in lines
                        if re.match(r'\s*//\s*@version\s', l)), None)
    lines = [l for l in lines if not re.match(r'\s*//\s*@(namespace|version|updateURL|downloadURL)\b', l)]
    while lines and not lines[-1].strip():
        lines.pop()
    name_at = next(i for i, l in enumerate(lines) if re.match(r'\s*//\s*@name\s', l))
    lines[name_at + 1:name_at + 1] = [f'// @namespace    {NS}', '// @version      {VERSION}']
    lines += [f'// @updateURL    {RAW}/slot-{n}.user.js', f'// @downloadURL  {RAW}/slot-{n}.user.js']
    new_header = '\n'.join(['// ==UserScript==', *lines, '// ==/UserScript=='])
    if own_version:
        new_header += f'\n// Script version: {own_version}'
    return source.replace(header, new_header, 1)


def header_options(source):
    lines = meta_lines(HEADER_RE.search(source).group(0))

    def values(key):
        return [re.split(r'\s+', l.strip(), maxsplit=2)[2].strip() for l in lines
                if re.match(rf'\s*//\s*@{key}\s', l)]
    options = json.loads(json.dumps(OPTIONS))
    run_at = values('run-at')
    options['override'].update({
        'orig_matches': values('match'), 'orig_includes': values('include'),
        'orig_excludes': values('exclude'), 'orig_connects': values('connect'),
        'orig_run_at': run_at[0] if run_at else 'document-idle', 'orig_run_in': [],
        'orig_noframes': True if any(re.match(r'\s*//\s*@noframes\b', l) for l in lines) else None,
        'orig_tags': [],
    })
    return options


def entry(name, source, position, enabled, file_url):
    return {
        'name': name, 'options': header_options(source),
        'storage': {'ts': 0, 'data': {}}, 'enabled': enabled, 'position': position,
        'file_url': file_url, 'uuid': str(uuid.uuid5(uuid.NAMESPACE_URL, f'{NS}#{position}:{name}')),
        'source': base64.b64encode(source.encode('utf-8')).decode('ascii'),
    }


def main():
    cfg = json.loads((ROOT / 'slots.json').read_text(encoding='utf-8'))
    own = []
    for i in range(1, SLOTS + 1):
        n = f'{i:02d}'
        name = cfg['slots'].get(n)
        body = to_slot((ROOT / 'scripts' / f'{name}.user.js').read_text(encoding='utf-8'), n) if name else \
            to_slot(stub(n), n)
        path = ROOT / 'slots' / f'slot-{n}.user.js'
        version = STAMP
        if path.exists():
            old = path.read_text(encoding='utf-8')
            m = re.search(r'//\s*@version\s+(\S+)', old)
            if m and re.sub(r'(//\s*@version\s+)\S+', r'\1{VERSION}', old, count=1) == body:
                version = m.group(1)
        text = body.replace('{VERSION}', version, 1)
        path.write_text(text, encoding='utf-8', newline='')
        # Transition (2026-12-29): devices installed before the rename still fetch slots/NN.user.js.
        # An identical copy there carries the new update URL to them; delete these copies once every
        # device shows slot-NN in its Update URL.
        (ROOT / 'slots' / f'{n}.user.js').write_text(text, encoding='utf-8', newline='')
        own.append(entry(name or f'Empty Slot {n}', text, i, True, f'{RAW}/slot-{n}.user.js'))

    external = []
    for pos, (name, meta) in enumerate(cfg['external'].items(), SLOTS + 1):
        src = (ROOT / 'external' / f'{name}.user.js').read_text(encoding='utf-8')
        m = re.search(r'//\s*@name\s+(.+)', src)
        external.append(entry(m.group(1).strip(), src, pos, meta['enabled'], meta['file_url']))

    # Pack positions follow the display order in slots.json ("order"), which can differ from slot numbers.
    order = cfg.get('order', [])
    keys = [cfg['slots'].get(f'{i:02d}', f'Empty Slot {i:02d}') for i in range(1, SLOTS + 1)] + list(cfg['external'])
    rank = {k: order.index(k) if k in order else len(order) + j for j, k in enumerate(keys)}
    for e, k in zip(own + external, keys):
        e['position'] = rank[k] + 1
    for fname, scripts in (('Own Scripts.txt', own), ('All Scripts.txt', own + external)):
        scripts = sorted(scripts, key=lambda s: s['position'])
        if fname == 'Own Scripts.txt':
            scripts = [dict(s, position=i) for i, s in enumerate(scripts, 1)]
        pack = {'created_by': 'Tampermonkey', 'version': '1', 'scripts': scripts}
        (ROOT / fname).write_text(json.dumps(pack, ensure_ascii=False), encoding='utf-8')
    print('stamp', STAMP)


if __name__ == '__main__':
    main()
