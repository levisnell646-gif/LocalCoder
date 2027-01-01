function testConflictHint(checks, allowTestEdits) {
 const independent=checks.filter(c=>String(c.command).startsWith('requirement_oracle:'));
 const failed=checks.filter(c=>c.passed===false&&!c.blocked);
 if(!independent.length||!independent.every(c=>c.passed===true)||!failed.length)return '';
 return 'Independent behavior checks passed but project checks failed. This is a disagreement, not proof that either side is correct. Inspect the failing assertion, derive its expected result from the original requirements independently, and check for an implementation defect not covered by the oracle. '+(allowTestEdits?'Correct a generated test only if its expectation demonstrably contradicts the requirements. Preserve valid assertions and rerun all checks.':'Existing tests are protected; do not edit them. Report unresolved contradictions rather than changing correct behavior.');
}
module.exports={testConflictHint};

function shouldCheckBehavior(failures, blocked, timeAvailable) {
  if (blocked.length) return false;
  if (!failures.length) return true;
  return timeAvailable && failures.every(item =>
    !item.blocked && item.exitCode === 1 &&
    /\b(?:ERR_ASSERTION|AssertionError|deepStrictEqual|strictEqual)\b/.test(item.output || '') &&
    !/timeout|timed out|permission denied|ERR_ACCESS_DENIED/i.test(item.output));
}

function screenRepairs(request, candidates, allowTestEdits) {
  const {validateCandidateChanges,isTestPath}=require('./candidate-repair');
  const {diagnoseGeneratedTestExpectations,checkLiteralIdentity}=require('./requirement-oracle');
  const rejected=[];
  const accepted=candidates.filter(candidate=>{
    try {
      const changes=validateCandidateChanges(candidate.changes);
      require('./requirement-oracle').checkGridAccess(request,new Map(changes.map(c=>[c.path,c.content])));
      const tests=changes.filter(c=>isTestPath(c.path));
      if (!tests.length) return true;
      if (!allowTestEdits) throw Error('Test edits are protected');
      checkLiteralIdentity(tests);
      const files=new Map(tests.map(c=>[c.path,c.content]));
      const diagnosis=diagnoseGeneratedTestExpectations(request,files);
      if(diagnosis.mismatches.length) throw Error(diagnosis.text);
      return true;
    } catch(error) {
      rejected.push(String(error.message).slice(0,450));
      return false;
    }
  });
  return {accepted,rejected};
}
Object.assign(module.exports,{shouldCheckBehavior,screenRepairs});
