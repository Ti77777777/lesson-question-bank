// Kept equivalent to app/math_notation.py; protected text remains verbatim.
const PRIMES = new Map([[String.raw`\prime`, 1], ['′', 1], ['″', 2]]);
const SCRIPTS = new Set(['_', '^']);
const CLOSERS = new Map([[')', '('], [']', '['], ['}', '{']]);

const GROUP_COMMANDS = new Map(
  [['frac', 2], ['dfrac', 2], ['tfrac', 2], ['binom', 2], ['sqrt', 1],
   ['overline', 1], ['underline', 1], ['vec', 1], ['hat', 1], ['boxed', 1]]
    .map(([command, arity]) => ['\\' + command, arity])
);

function atomStart(tokens, end) {
  const token = tokens[end][0];
  if (CLOSERS.has(token)) {
    const stack = [token];
    for (let i = end - 1; i >= 0; i--) {
      const current = tokens[i][0];
      if (CLOSERS.has(current)) stack.push(current);
      else if (current === CLOSERS.get(stack.at(-1))) {
        stack.pop();
        if (!stack.length) return tokens[i - 1]?.[0] === String.raw`\left` ? i - 1 : i;
      }
    }
  }
  return /^(?:\\[A-Za-z]+|[A-Za-z0-9\u0370-\u03ff])$/.test(token) && !PRIMES.has(token) ? end : null;
}

function compoundStart(tokens, base) {
  for (const arity of [1, 2]) {
    if (base < 1) break;
    if (GROUP_COMMANDS.get(tokens[base - 1][0]) === arity) return base - 1;
    if (tokens[base - 1][0] !== '}') break;
    base = atomStart(tokens, base - 1);
    if (base === null) break;
  }
  return null;
}

function symbols(value) {
  value = value.replace(/[−－＋＝＜＞]/g, c => ({'−':'-','－':'-','＋':'+','＝':'=','＜':'<','＞':'>'}[c]));
  if (!/\\prime|[′″]/.test(value)) return value;
  const tokens = [...value.matchAll(/\\[A-Za-z]+|\\[\s\S]|[^\s]/g)];
  const out = [];
  let offset = 0, i = 0;
  while (i < tokens.length) {
    if (!PRIMES.has(tokens[i][0])) {
      i++;
      continue;
    }
    const first = i;
    let count = 0;
    while (i < tokens.length && PRIMES.has(tokens[i][0])) {
      count += PRIMES.get(tokens[i][0]);
      i++;
    }
    const primeStart = tokens[first].index;
    const last = tokens[i - 1];
    const primeEnd = last.index + last[0].length;
    let base = first ? atomStart(tokens, first - 1) : null;
    let hasSuperscript = false;
    while (base !== null && base >= 2 && SCRIPTS.has(tokens[base - 1][0])) {
      hasSuperscript ||= tokens[base - 1][0] === '^';
      base = atomStart(tokens, base - 2);
    }
    if (base !== null && tokens[base][0] === '{') base = compoundStart(tokens, base) ?? base;
    const primes = String.raw`\prime`.repeat(count);
    if (base === null || hasSuperscript || tokens[base].index < offset) {
      const original = value.slice(primeStart, primeEnd);
      out.push(value.slice(offset, primeStart), /[′″]/.test(original) ? primes + '{}' : original);
    } else {
      const start = tokens[base].index;
      const expression = value.slice(start, primeStart).trimEnd() + '^{' + primes + '}';
      out.push(value.slice(offset, start), SCRIPTS.has(tokens[i]?.[0]) ? '{' + expression + '}' : expression);
    }
    offset = primeEnd;
  }
  return out.join('') + value.slice(offset);
}

export function normaliseMathBody(value) {
  const protectedText=/\\(?:text(?:normal|rm|bf|it)?|textrm|textbf|textit|operatorname)\s*\{/g;
  let out='',start=0,match;
  while((match=protectedText.exec(value))){
    out+=symbols(value.slice(start,match.index));
    let end=protectedText.lastIndex,depth=1;
    while(end<value.length&&depth){if(value[end]==='\\'){end+=2;continue;}if(value[end]==='{')depth++;else if(value[end]==='}')depth--;end++;}
    out+=value.slice(match.index,end);start=end;protectedText.lastIndex=end;
  }
  return out+symbols(value.slice(start));
}
