"""Conservative repairs inside delimited mathematics; never rewrite prose."""
import re

# Consume escaped characters as a pair outside formulas, so an even run
# of backslashes does not hide a following math delimiter.
_TOKEN = re.compile(
    r'\\\[((?:\\(?!\]).|[^\\])*?)\\\]'
    r'|\\\(((?:\\(?!\)).|[^\\])*?)\\\)'
    r'|\$\$((?:\\.|(?!\$\$)[^\\])*?)\$\$'
    r'|\$(?!\$)((?:\\[^\n]|[^$\\\n])+?)\$|\\.', re.S)


def math_spans(value):
    """Yield (start, end, body_start, body_end, display) for complete formulas."""
    for match in _TOKEN.finditer(value):
        group = match.lastindex
        if group is not None:
            yield match.start(), match.end(), *match.span(group), group in (1, 3)


TEXT = re.compile(r'\\(?:text(?:normal|rm|bf|it)?|textrm|textbf|textit|operatorname)\s*\{')
_MATH_TOKEN = re.compile(r'\\[A-Za-z]+|\\.|[^\s]', re.S)
_PRIMES = {r'\prime': 1, '′': 1, '″': 2}
_SCRIPTS = {'_', '^'}
_CLOSERS = {')': '(', ']': '[', '}': '{'}
_GROUP_COMMANDS = {r'\frac': 2, r'\dfrac': 2, r'\tfrac': 2, r'\binom': 2,
                   r'\sqrt': 1, r'\overline': 1, r'\underline': 1,
                   r'\vec': 1, r'\hat': 1, r'\boxed': 1}


def _atom_start(tokens, end):
    """Locate the last atom, including a balanced group when present."""
    token = tokens[end][0]
    if end > 0 and tokens[end - 1][0] == r'\right':
        depth = 1
        for i in range(end - 2, -1, -1):
            if tokens[i][0] == r'\right':
                depth += 1
            elif tokens[i][0] == r'\left':
                depth -= 1
                if not depth:
                    return i
    if token in _CLOSERS:
        stack = [token]
        for i in range(end - 1, -1, -1):
            current = tokens[i][0]
            if current in _CLOSERS and (token != '}' or current == '}'):
                stack.append(current)
            elif current == _CLOSERS[stack[-1]]:
                stack.pop()
                if not stack:
                    return i - 1 if i > 0 and tokens[i - 1][0] == r'\left' else i
    if re.fullmatch(r'\\[A-Za-z]+|[A-Za-z0-9\u0370-\u03ff]', token) and token not in _PRIMES:
        return end
    return None


def _compound_start(tokens, base):
    # Braced macro arguments belong to their command, like a subscript belongs to its base.
    if base > 0 and tokens[base - 1][0] == ']':
        index = _atom_start(tokens, base - 1)
        if index and tokens[index - 1][0] == r'\sqrt':
            return index - 1
    for arity in (1, 2):
        if base < 1:
            break
        if _GROUP_COMMANDS.get(tokens[base - 1][0]) == arity:
            return base - 1
        if tokens[base - 1][0] != '}':
            break
        base = _atom_start(tokens, base - 1)
        if base is None:
            break
    return None


def _symbols(value):
    value = value.translate(str.maketrans('−－＋＝＜＞', '--+=<>'))
    if not re.search(r'\\prime|[′″]', value):
        return value
    tokens = list(_MATH_TOKEN.finditer(value))
    edits = []
    i = 0
    while i < len(tokens):
        if tokens[i][0] not in _PRIMES:
            i += 1
            continue
        first = i
        count = 0
        while i < len(tokens) and tokens[i][0] in _PRIMES:
            count += _PRIMES[tokens[i][0]]
            i += 1
        prime_start, prime_end = tokens[first].start(), tokens[i - 1].end()
        base = _atom_start(tokens, first - 1) if first else None
        has_superscript = False
        while base is not None and base >= 2 and tokens[base - 1][0] in _SCRIPTS:
            has_superscript |= tokens[base - 1][0] == '^'
            base = _atom_start(tokens, base - 2)
        if base is not None and tokens[base][0] == '{':
            compound = _compound_start(tokens, base)
            if compound is not None:
                base = compound
        primes = r'\prime' * count
        if base is None or has_superscript:
            # A standalone TeX prime after an existing superscript is valid.
            original = value[prime_start:prime_end]
            if '′' in original or '″' in original:
                edits.append((prime_start, prime_end, primes + '{}'))
            continue
        scripted = i < len(tokens) and tokens[i][0] in _SCRIPTS
        if scripted:
            start = tokens[base].start()
            edits.append((start, start, '{'))
        edits.append((tokens[first - 1].end(), prime_end, '^{' + primes + '}' + ('}' if scripted else '')))

    # Insertions at a base never replace its contents. Inner derivatives and
    # enclosing derivatives can therefore be rewritten in the same pass.
    pieces = []
    offset = 0
    for start, end, replacement in sorted(edits, key=lambda edit: edit[0]):
        pieces.extend((value[offset:start], replacement))
        offset = end
    return ''.join(pieces) + value[offset:]


def normalise_math_body(value):
    out=[];start=0
    while match := TEXT.search(value,start):
        out.append(_symbols(value[start:match.start()]))
        end=match.end();depth=1
        while end<len(value) and depth:
            if value[end]=='\\':end+=2;continue
            if value[end]=='{':depth+=1
            elif value[end]=='}':depth-=1
            end+=1
        out.append(value[match.start():end]);start=end
    out.append(_symbols(value[start:]))
    return ''.join(out)


def normalise_math_notation(value):
    parts = []
    offset = 0
    for _, _, start, end, _ in math_spans(value):
        parts.extend((value[offset:start], normalise_math_body(value[start:end])))
        offset = end
    parts.append(value[offset:])
    return ''.join(parts)
