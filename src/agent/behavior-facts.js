'use strict';
function facts(contract,results){
 const out={};
 for(const r of results){
  if(!r.passed||r.error)continue;
  const [x,lo,hi]=r.args;
  let key;
  if(contract.kind==='fill4'&&Array.isArray(x)&&Array.isArray(r.expected)){
    let changed=0,isolated=0;
    x.forEach((row,i)=>row.forEach((v,j)=>{
      if(v===x[lo]?.[hi]){
        if(r.expected[i][j]!==v)changed++;
        else isolated++;
      }
    }));
    if(changed>1&&isolated>0){
      key='connected';
      if(!out.outside)out.outside=contract.functionName+' preserved '+isolated+' disconnected same-color cells in '+JSON.stringify(r.args)+' => '+JSON.stringify(r.expected);
    }
    if(x[lo]?.[hi]===r.args[3]&&JSON.stringify(x)===JSON.stringify(r.expected))key='same';
  }

  if(contract.kind==='clampRange'&&lo<hi)key=x<lo?'below':x>hi?'above':x>lo&&x<hi?'inside':null;
  if(contract.kind==='spreadRange')key=x.length===0?'empty':Math.min(...x)<0&&Math.max(...x)>0?'mixed':x.every(n=>n>0)?'positive':null;
  if(contract.kind==='sortedCopy'&&x.length>1&&x[0]>x[1]&&contract.assertions?.some(a=>a.name===r.name&&a.newArray))out.unchanged=contract.functionName+' verified unchanged input '+JSON.stringify(x);
  if(contract.kind==='sortedCopy'&&x.length===1&&contract.assertions?.some(a=>a.name===r.name&&a.newArray))key='singleton';
  if(contract.kind==='sortedCopy'&&new Set(x).size<x.length)key='duplicates';
  if(contract.kind==='pricedItems')key=x.length===0?'empty':x.some(i=>!Number.isInteger(i.price))?'rounding':x.length>1?'multiple':'single';
  if(contract.kind==='stableUnique'&&contract.guards?.preserveInput)key='unchanged';
  if(key&&!out[key])out[key]=contract.functionName+' '+key+' input '+JSON.stringify(r.args)+' returned '+JSON.stringify(r.expected);
 }
 if(out.mixed&&out.positive)out.spread=out.mixed+' and '+out.positive;
 if(['multiply','powerOfTwo'].includes(contract.kind)){
  const good=results.filter(r=>r.passed&&!r.error);
  const samples=contract.kind==='multiply'?[n=>n<0,n=>n===0,n=>n>1]:[n=>n<0,n=>n===0,n=>n===3,n=>n===4];
  const rows=samples.map(fn=>good.find(r=>fn(r.args[0])));
  if(rows.every(Boolean))out['power'+(contract.exponent||'Two')]=rows.map(r=>contract.functionName+'('+r.args[0]+') = '+r.expected).join(', ');
 }
 return out;
}
function match(row,description){
 if(!row?.passed||!row.facts)return null;
 const text=description.replaceAll(String.fromCharCode(96),'').trim().replace(/\.$/,'').toLowerCase();
 if(row.kind==='sortedCopy'&&text==='input array is not modified by '+row.functionName.toLowerCase())return row.facts.unchanged;
 if(row.kind==='sortedCopy'&&!row.descending&&text==='arrays with duplicate values are sorted correctly')return row.facts.duplicates;
 if(row.kind==='sortedCopy'&&text===row.functionName.toLowerCase()+' handles single-element arrays by returning that element as a new array')return row.facts.singleton;
 if(row.kind==='fill4'){
   const name=row.functionName.toLowerCase();
   if(/^cells outside the (?:4-directionally )?connected region remain unchanged$/.test(text))return row.facts.outside;
   if(/^when newcolor equals the original color,? the grid remains unchanged$/.test(text))return row.facts.same;
   const claim=text.replace(/ defined by 4-directional connectivity$/,'').replace(/^the /,'').replace(/^function /,'');
   if(!claim.startsWith(name+' '))return null;
   const behavior=claim.slice(name.length+1).replace(/^function /,'').replace(/^correctly /,'');
   if(/^(?:changes|modifies|recolors|fills) (?:the color of )?(?:all )?(?:4-directionally )?connected cells (?:of|with) the same (?:original )?color (?:to|with) (?:the )?newcolor(?: in a 2d numeric grid)?(?: and returns the (?:modified|updated) grid)?$/.test(behavior))return row.facts.connected;
   if(/^(?:does not modify|preserves|does not change) (?:any )?cells outside the connected region(?: of the same color| of the start(?:ing)? cell)?$/.test(behavior))return row.facts.outside;
   if(/^returns the original grid(?: unchanged)? when newcolor equals the original color(?: of the connected region)?$/.test(behavior))return row.facts.same;
 }
 if(row.kind==='clampRange'){
  const m=/^(?:the )?(?:clamp(?: function)? )?(?:returns? )?(?:input )?values? (above max(?:imum)?|below min(?:imum)?|within range|in range) (?:returns? |(?:is|are) (?:returned )?|remains? )(max(?:imum)?|min(?:imum)?|unchanged)$/.exec(text.replace(/\bthe /g,''));
  if(m){const k=m[1].startsWith('above')?'above':m[1].startsWith('below')?'below':'inside';
   if(m[2].startsWith({above:'max',below:'min',inside:'unchanged'}[k]))return row.facts[k]}
 }
 if(row.kind==='spreadRange'&&/^(?:the )?fn(?: function)? (?:returns|computes|calculates) the (?:arithmetic )?difference between the largest and smallest (?:numbers?|values?)(?: in the (?:provided |input )?array)?$/.test(text.replace(row.functionName.toLowerCase(),'fn')))return row.facts.spread;
 if(row.functionName && text.startsWith('the '+row.functionName.toLowerCase()+'(n) function returns ')){
   const tail=text.slice(row.functionName.length+'the (n) function returns '.length);
   if(row.kind==='multiply'&&/^the product of n and itself(?: for any numeric input)?$/.test(tail))return row.facts.power2;
   if(row.kind==='multiply'&&/^the product of n multiplied by itself three times(?: for any numeric input)?$/.test(tail))return row.facts.power3;
   if(row.kind==='powerOfTwo'&&/^true if n is a positive power of two,? and false otherwise \(including 0 and negative numbers\)$/.test(tail))return row.facts.powerTwo;
 }
 return null;
}
module.exports={facts,match};
function timeoutProof(lines, passedNames) {
  return lines.find(line => {
    const m = /^\s*test\((['"])([^'"]+)\1,\s*\(\)\s*=>\s*assert\.(?:equal|strictEqual)\((\w+)\(\{\s*timeout:\s*(\d+)\s*\}\)\.timeout,\s*\4\)\s*\);?\s*$/.exec(line);
    return m && /custom timeout/i.test(m[2]) && passedNames.some(p => p.includes(m[2]));
  });
}
module.exports.timeoutProof = timeoutProof;

function clampCoverage(lines, passed) {
  const hits=new Map();
  for(const line of lines) {
    const m=/^\s*test\((['"])([^'"]+)\1,\s*\(\)\s*=>\s*assert\.(?:equal|strictEqual)\(clamp\((-?\d+),\s*(-?\d+),\s*(-?\d+)\),\s*(-?\d+)\)\);?\s*$/.exec(line);
    if(!m||!passed.some(p=>p.includes(m[2])))continue;
    const [x,lo,hi,y]=m.slice(3).map(Number);
    if(!(lo<hi)||x===lo||x===hi||y!==Math.max(lo,Math.min(x,hi)))continue;
    hits.set(x<lo?'below':x>hi?'above':'inside',line.trim());
  }
  if(hits.size===3)return hits.get('inside');
}
module.exports.clampCoverage=clampCoverage;
