import { createHash } from 'node:crypto'

const SCALE=1000000n

export function deterministicUnit(seed,...keys){
  const digest=createHash('sha256').update([seed,...keys].join(':')).digest()
  return Number(digest.readBigUInt64BE(0)%SCALE)/Number(SCALE)
}

function triangularQuantile(unit,low,mode,high){
  if(low===high)return 0
  const spread=high-low,cut=(mode-low)/spread
  return unit<cut?Math.sqrt(unit*cut):1-Math.sqrt((1-unit)*(1-cut))
}

export function sampleTriangularNumeric({low,expected,high,unit}){
  const lo=BigInt(low),mid=BigInt(expected),hi=BigInt(high)
  if(lo>mid||mid>hi)throw new Error('Triangular range must be ordered')
  if(lo===hi)return lo
  const quantile=BigInt(Math.round(triangularQuantile(unit,Number(lo),Number(mid),Number(hi))*Number(SCALE)))
  return lo+(hi-lo)*quantile/SCALE
}

const DAY=86400000
const dayNumber=(date)=>Math.trunc(Date.parse(`${date}T00:00:00Z`)/DAY)
const dateFromDay=(day)=>new Date(day*DAY).toISOString().slice(0,10)
export function sampleTriangularDate({low,expected,high,unit}){
  return dateFromDay(Number(sampleTriangularNumeric({low:dayNumber(low),expected:dayNumber(expected),high:dayNumber(high),unit})))
}

export function percentile(values,basisPoints){
  if(!values.length)throw new Error('Percentile requires values')
  if(!Number.isInteger(basisPoints)||basisPoints<0||basisPoints>10000)throw new Error('Percentile must be from 0 through 10000 basis points')
  const sorted=[...values].map(BigInt).sort((a,b)=>a<b?-1:a>b?1:0)
  return sorted[Math.round((sorted.length-1)*basisPoints/10000)]
}

export function normalizeCriterion(value,{direction,unacceptable,ideal}){
  const actual=BigInt(value),bad=BigInt(unacceptable),good=BigInt(ideal)
  if(bad===good)throw new Error('Criterion thresholds must differ')
  let score=direction==='lower'?(bad-actual)*10000n/(bad-good):(actual-bad)*10000n/(good-bad)
  if(score<0n)score=0n;if(score>10000n)score=10000n
  return score
}

export function weightedScore(metrics,criteria){
  let total=0n,weights=0n
  for(const criterion of criteria){const weight=BigInt(criterion.weightBasisPoints);weights+=weight
    total+=normalizeCriterion(metrics[criterion.metric],criterion)*weight}
  if(weights!==10000n)throw new Error('Preference weights must total 10000 basis points')
  return total/10000n
}

export function guardrailResult(values,{direction,threshold,requiredProbabilityBasisPoints}){
  const target=BigInt(threshold),passed=values.filter((value)=>direction==='lower'?BigInt(value)<=target:BigInt(value)>=target).length
  const probability=BigInt(passed)*10000n/BigInt(values.length)
  return {probabilityBasisPoints:probability,passed:probability>=BigInt(requiredProbabilityBasisPoints)}
}

export function sampleUncertainInput(input,{seed,runIndex,factorUnits=new Map()}){
  const occurrence=deterministicUnit(seed,'occurrence',input.id,runIndex)
  if(occurrence>=Number(input.occurrenceProbabilityBasisPoints??10000)/10000)return input.valueType==='date'?null:0n
  let unit
  if(input.riskFactorId){const key=String(input.riskFactorId);if(!factorUnits.has(key))factorUnits.set(key,deterministicUnit(seed,'factor',key,runIndex));unit=factorUnits.get(key)}
  else unit=deterministicUnit(seed,'input',input.id,runIndex)
  if(input.direction==='opposite')unit=1-unit
  if(input.valueType==='date')return sampleTriangularDate({low:input.lowDate,expected:input.expectedDate,high:input.highDate,unit})
  return sampleTriangularNumeric({low:input.lowNumeric,expected:input.expectedNumeric,high:input.highNumeric,unit})
}

function metric(row,name){
  if(name==='minimum_cash')return row.cashMinor
  if(name==='minimum_free_cash')return row.freeCashMinor
  if(name==='ending_net_worth')return row.netWorthMinor
  if(name==='ending_debt')return row.liabilitiesMinor
  if(name==='ending_savings')return row.savingsMinor??0n
  if(name==='goal_funding')return row.feasibleReservedMinor
  return 0n
}

export function summarizeSimulation(runRows,criteria=[]){
  if(!runRows.length)throw new Error('Simulation requires at least one run')
  const months=runRows[0].map((row)=>row.month)
  const rows=months.map((month,index)=>{const at=(field)=>runRows.map((run)=>BigInt(run[index][field]??0))
    return {month,cash:{p10:percentile(at('cashMinor'),1000),p50:percentile(at('cashMinor'),5000),p90:percentile(at('cashMinor'),9000)},
      freeCash:{p10:percentile(at('freeCashMinor'),1000),p50:percentile(at('freeCashMinor'),5000),p90:percentile(at('freeCashMinor'),9000)},
      netWorth:{p10:percentile(at('netWorthMinor'),1000),p50:percentile(at('netWorthMinor'),5000),p90:percentile(at('netWorthMinor'),9000)},
      debt:{p10:percentile(at('liabilitiesMinor'),1000),p50:percentile(at('liabilitiesMinor'),5000),p90:percentile(at('liabilitiesMinor'),9000)}}})
  const criterionResults=criteria.map((criterion)=>{const values=runRows.map((run)=>criterion.metric.startsWith('minimum_')
      ?run.reduce((best,row)=>criterion.direction==='lower'?(metric(row,criterion.metric)>best?metric(row,criterion.metric):best):(metric(row,criterion.metric)<best?metric(row,criterion.metric):best),metric(run[0],criterion.metric))
      :metric(run.at(-1),criterion.metric))
    if(criterion.criterionType==='guardrail')return {...criterion,...guardrailResult(values,criterion),p10:percentile(values,1000),p50:percentile(values,5000),p90:percentile(values,9000)}
    return {...criterion,p10:percentile(values,1000),p50:percentile(values,5000),p90:percentile(values,9000),score:normalizeCriterion(percentile(values,5000),criterion)}
  })
  const preferences=criterionResults.filter((item)=>item.criterionType==='preference')
  const score=preferences.length?preferences.reduce((sum,item)=>sum+item.score*BigInt(item.weightBasisPoints),0n)/10000n:null
  return {rows,criteria:criterionResults,score,viable:criterionResults.filter((item)=>item.criterionType==='guardrail').every((item)=>item.passed)}
}
