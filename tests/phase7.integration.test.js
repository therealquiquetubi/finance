import assert from 'node:assert/strict'
import test from 'node:test'
import {createScenarioFamily,addDecisionBranch,addOutcome,addRiskFactor,reviewScorecard,decideFamily,createFamilyRevision} from '../src/modules/scenario-planning/scenario-planning.service.js'
import {findScenarioFamily} from '../src/modules/scenario-planning/scenario-planning.repository.js'
import {createIsolatedTestDatabase} from './helpers/test-database.js'

if(!process.env.TEST_DATABASE_URL)test('Phase 7 database behavior',{skip:'TEST_DATABASE_URL is not configured'},()=>{})
else test('scenario families validate trees, lock snapshots, and remain outside the ledger',async(context)=>{
  const database=await createIsolatedTestDatabase();context.after(()=>database.close())
  const userId=(await database.pool.query(`INSERT INTO users(email,password_hash) VALUES('phase7@example.com','x') RETURNING id`)).rows[0].id
  const otherId=(await database.pool.query(`INSERT INTO users(email,password_hash) VALUES('phase7-other@example.com','x') RETURNING id`)).rows[0].id
  const familyId=await createScenarioFamily(database.pool,{userId,input:{name:'Change jobs',notes:'Compare offers',horizon:'12',simulationRuns:'250'}})
  const branchId=await addDecisionBranch(database.pool,{userId,familyId,input:{name:'Take offer'}})
  await addOutcome(database.pool,{userId,familyId,branchId,input:{name:'Role continues',probability:'80'}})
  await addOutcome(database.pool,{userId,familyId,branchId,input:{name:'Probation ends early',probability:'20'}})
  await addRiskFactor(database.pool,{userId,familyId,input:{name:'Employment market',templateKey:'job_loss',description:'Correlated income risk'}})
  await reviewScorecard(database.pool,{userId,familyId})
  const snapshotId=await decideFamily(database.pool,{userId,familyId,timeZone:'America/Mexico_City',input:{branchId,rationale:'Best resilient option'}})
  const family=await findScenarioFamily(database.pool,userId,familyId)
  assert.equal(family.revision.status,'decided');assert.equal(String(family.snapshot.id),String(snapshotId));assert.match(family.snapshot.payload_hash,/^[0-9a-f]{64}$/)
  await assert.rejects(database.pool.query(`UPDATE scenario_nodes SET name='Changed' WHERE user_id=$1 AND id=$2`,[userId,branchId]),/immutable/i)
  await assert.rejects(database.pool.query(`UPDATE scenario_decision_snapshots SET rationale='Changed' WHERE id=$1`,[snapshotId]),/immutable/i)
  await assert.rejects(database.pool.query(`INSERT INTO scenario_nodes(user_id,revision_id,projection_scenario_id,kind,name)
    SELECT $1,revision_id,projection_scenario_id,'decision','Cross user' FROM scenario_nodes WHERE id=$2`,[otherId,branchId]),/foreign key|unique|immutable/i)
  const revisionId=await createFamilyRevision(database.pool,{userId,familyId});const revised=await findScenarioFamily(database.pool,userId,familyId)
  assert.equal(String(revised.revision.id),String(revisionId));assert.equal(revised.revision.revision_number,2);assert.equal(revised.revision.status,'draft');assert.equal(revised.nodes.filter((row)=>row.kind==='decision').length,1)
  assert.equal((await database.pool.query(`SELECT count(*) FROM transactions WHERE user_id=$1`,[userId])).rows[0].count,'0')
})
