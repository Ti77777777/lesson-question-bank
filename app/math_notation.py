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
PRIMES = re.compile(
    r'(\\(?!prime\b)[A-Za-z]+|(?<![A-Za-z\\])[A-Za-z0-9\u0370-\u03ff]|[)}\]])\s*((?:(?:\\prime\b|[′″])\s*)+)')


def _symbols(value):
    def derivative(match):
        count = len(re.findall(r'\\prime\b|′', match[2])) + match[2].count('″') * 2
        primes = r'\prime' * count
        if value[match.end():].startswith(('^', '_')) and match[1] not in ')}]':
            return '{' + match[1] + '^{' + primes + '}}'
        return match[1] + '^{' + primes + '}'
    return PRIMES.sub(derivative, value.translate(str.maketrans('−－＋＝＜＞', '--+=<>')))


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
