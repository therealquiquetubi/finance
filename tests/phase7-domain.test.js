import assert from 'node:assert/strict'
import test from 'node:test'
import { deterministicUnit,guardrailResult,normalizeCriterion,percentile,sampleTriangularDate,sampleTriangularNumeric,sampleUncertainInput,summarizeSimulation,weightedScore } from '../src/lib/scenario-simulation.js'

test('scenario sampling is seeded, bounded, and factor-correlated',()=>{
  assert.equal(deterministicUnit(42,'a'),deterministicUnit(42,'a'))
  assert.equal(sampleTriangularNumeric({low:0n,expected:50n,high:100n,unit:0}),0n)
  assert.equal(sampleTriangularNumeric({low:0n,expected:50n,high:100n,unit:1}),100n)
  assert.equal(sampleTriangularDate({low:'2026-01-01',expected:'2026-01-10',high:'2026-01-20',unit:0}),'2026-01-01')
  const factors=new Map(),base={valueType:'money',lowNumeric:0n,expectedNumeric:50n,highNumeric:100n,riskFactorId:3,occurrenceProbabilityBasisPoints:10000}
  assert.equal(sampleUncertainInput({...base,id:1},{seed:7,runIndex:2,factorUnits:factors}),sampleUncertainInput({...base,id:2},{seed:7,runIndex:2,factorUnits:factors}))
})

test('percentiles, fixed scoring, and guardrails use exact basis points',()=>{
  assert.equal(percentile([1n,2n,3n,4n,5n],5000),3n)
  assert.equal(normalizeCriterion(50n,{direction:'higher',unacceptable:0n,ideal:100n}),5000n)
  assert.equal(normalizeCriterion(20n,{direction:'lower',unacceptable:100n,ideal:0n}),8000n)
  assert.equal(weightedScore({cash:50n,debt:20n},[{metric:'cash',direction:'higher',unacceptable:0n,ideal:100n,weightBasisPoints:5000},{metric:'debt',direction:'lower',unacceptable:100n,ideal:0n,weightBasisPoints:5000}]),6500n)
  assert.deepEqual(guardrailResult([10n,20n,30n],{direction:'higher',threshold:20n,requiredProbabilityBasisPoints:6000}),{probabilityBasisPoints:6666n,passed:true})
})

test('simulation summaries preserve exact percentile bands',()=>{
  const row=(cash)=>[{month:'2026-08',cashMinor:cash,freeCashMinor:cash,netWorthMinor:cash*2n,liabilitiesMinor:10n,feasibleReservedMinor:0n}]
  const result=summarizeSimulation([row(10n),row(20n),row(30n)])
  assert.equal(result.rows[0].cash.p50,20n)
})
