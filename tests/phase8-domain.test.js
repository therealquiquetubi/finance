import assert from 'node:assert/strict'
import test from 'node:test'
import {decodeStatementBuffer,normalizeStatementRow,parseDelimited,parseImportedDate,parseImportedMoney,rankLedgerCandidate,reconciliationEquation,rowFingerprint,ruleMatches} from '../src/lib/statement-import.js'

test('CSV parsing preserves quoted fields and rejects malformed shapes',()=>{const parsed=parseDelimited('Date,Description,Amount\n2026-01-01,"Shop, central",-12.50\n');assert.equal(parsed.rows[0][1],'Shop, central');assert.throws(()=>parseDelimited('a,b\n"bad,b'),/quoting/)})
test('statement dates, money, signs, and hashes normalize deterministically',()=>{assert.equal(parseImportedDate('31/01/2026','DD/MM/YYYY'),'2026-01-31');assert.equal(parseImportedMoney('1.234,56',','),123456n)
  const mapping={postingDateColumn:0,descriptionColumn:1,amountMode:'signed',amountColumn:2,dateFormat:'YYYY-MM-DD',decimalSeparator:'.',ledgerDateField:'posting',signMultiplier:1}
  const row=normalizeStatementRow(['2026-01-01','Payment','100.00'],mapping,{accountClass:'liability'});assert.equal(row.accountEffectMinor,-10000n);assert.equal(rowFingerprint(2,row),rowFingerprint(2,row));assert.match(rowFingerprint(2,row),/^[0-9a-f]{64}$/)})
test('reconciliation, rules, and candidate ranking remain exact',()=>{assert.deepEqual(reconciliationEquation({openingBalanceMinor:100n,closingBalanceMinor:130n,effects:[50n,-20n]}),{activityMinor:30n,expectedClosingMinor:130n,differenceMinor:0n,reconciled:true})
  assert.equal(ruleMatches({direction:'outflow',minimumMinor:null,maximumMinor:null,matchType:'contains',pattern:'market'},{description:'Central Market',accountEffectMinor:-100n}),true)
  assert.equal(rankLedgerCandidate({ledgerDate:'2026-01-02',description:'Central Market',accountEffectMinor:-100n},{transactionDate:'2026-01-03',description:'Market',accountEffectMinor:-100n}).days,1)
  assert.throws(()=>decodeStatementBuffer(Buffer.alloc(6*1024*1024)),/5 MiB/)})
