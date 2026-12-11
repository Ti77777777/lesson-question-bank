// Kept equivalent to app/math_notation.py; protected text remains verbatim.
function symbols(value) {
  return value.replace(/[−－＋＝＜＞]/g,c=>({'−':'-','－':'-','＋':'+','＝':'=','＜':'<','＞':'>'}[c]))
    .replace(/(\\(?!prime\b)[A-Za-z]+|(?<![A-Za-z\\])[A-Za-z0-9\u0370-\u03ff]|[)}\]])\s*((?:(?:\\prime\b|[′″])\s*)+)/g,(_,base,primes,offset,source)=>{
      const count=(primes.match(/\\prime\b|′/g)||[]).length+(primes.match(/″/g)||[]).length*2;
      const derivative = base+'^{'+String.raw`\prime`.repeat(count)+'}';
      return ['^','_'].includes(source[offset+_.length]) && !')}]'.includes(base)
        ? '{'+derivative+'}' : derivative;
    });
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
