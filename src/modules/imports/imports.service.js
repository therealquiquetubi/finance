import { withTransaction } from '../../db/pool.js'
import { parseMoney } from '../../lib/money.js'
import { asArray, readId, readText } from '../../lib/validation.js'
import { decodeStatementBuffer, normalizeStatementRow, parseDelimited, reconciliationEquation, rowFingerprint, sha256 } from '../../lib/statement-import.js'
import { postJournal } from '../ledger/ledger.service.js'
import { prepareJournal } from '../transactions/transactions.service.js'
import { findProfile, findRow, findStatement } from './imports.repository.js'
import { occurrenceFor } from '../scheduled/scheduled.service.js'
import { addOccurrenceAction, latestOccurrenceAction } from '../scheduled/scheduled.repository.js'

const fail=(message,statusCode=422)=>Object.assign(new Error(message),{statusCode})
const date=value=>{if(!/^\d{4}-\d{2}-\d{2}$/.test(value??''))throw fail('Enter a valid statement period');return value}
const databaseDate=value=>value instanceof Date?value.toISOString().slice(0,10):String(value).slice(0,10)

export async function createProfile(database,{userId,input}) {
  const accountClass=['asset','liability'].includes(input.accountClass)?input.accountClass:null
  if(!accountClass)throw fail('Choose an account class')
  const amountMode=input.amountMode==='debit_credit'?'debit_credit':'signed'
  const mapping={postingDateColumn:Number(input.postingDateColumn),transactionDateColumn:input.transactionDateColumn===''?null:Number(input.transactionDateColumn),descriptionColumn:Number(input.descriptionColumn),externalIdColumn:input.externalIdColumn===''?null:Number(input.externalIdColumn),runningBalanceColumn:input.runningBalanceColumn===''?null:Number(input.runningBalanceColumn),amountColumn:amountMode==='signed'?Number(input.amountColumn):null,debitColumn:amountMode==='debit_credit'?Number(input.debitColumn):null,creditColumn:amountMode==='debit_credit'?Number(input.creditColumn):null}
  if(Object.values(mapping).some(value=>value!==null&&(!Number.isInteger(value)||value<0||value>99)))throw fail('Column positions must be between 0 and 99')
  const name=readText(input.name,{label:'Profile name',maxLength:100})
  const delimiter=input.delimiter==='tab'?'tab':input.delimiter
  const result=await database.query(`INSERT INTO statement_import_profiles(user_id,name,account_class,default_account_id,delimiter,encoding,date_format,decimal_separator,amount_mode,ledger_date_field,sign_multiplier,mapping)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,[userId,name,accountClass,input.defaultAccountId?readId(input.defaultAccountId,'Default account'):null,delimiter,input.encoding,input.dateFormat,input.decimalSeparator,amountMode,input.ledgerDateField,Number(input.signMultiplier),JSON.stringify(mapping)])
  return result.rows[0].id
}

export function archiveProfile(database,{userId,profileId}) {return database.query('UPDATE statement_import_profiles SET archived_at=now(),updated_at=now() WHERE user_id=$1 AND id=$2 AND archived_at IS NULL',[userId,profileId])}

export async function createRule(database,{userId,input}) {
  const direction=['inflow','outflow','either'].includes(input.direction)?input.direction:null,matchType=['contains','prefix'].includes(input.matchType)?input.matchType:null,kind=['income','expense'].includes(input.kind)?input.kind:null
  if(!direction||!matchType||!kind)throw fail('Choose a valid rule shape')
  const pattern=readText(input.pattern,{label:'Pattern',maxLength:200}).toLowerCase(),categoryId=readId(input.categoryId,'Category')
  const category=(await database.query('SELECT id FROM categories WHERE user_id=$1 AND id=$2 AND kind=$3 AND archived_at IS NULL',[userId,categoryId,kind])).rows[0];if(!category)throw fail('Choose an active category matching the rule kind')
  const minimum=input.minimumAmount?parseMoney(input.minimumAmount):null,maximum=input.maximumAmount?parseMoney(input.maximumAmount):null;if(minimum!==null&&maximum!==null&&maximum<minimum)throw fail('Maximum amount must not be less than minimum')
  await database.query(`INSERT INTO import_categorization_rules(user_id,name,profile_id,account_id,direction,match_type,pattern,minimum_minor,maximum_minor,kind,category_id,priority) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,[userId,readText(input.name,{label:'Rule name',maxLength:100}),input.profileId?readId(input.profileId,'Profile'):null,input.accountId?readId(input.accountId,'Account'):null,direction,matchType,pattern,minimum?.toString()??null,maximum?.toString()??null,kind,categoryId,Number(input.priority||100)])
}
export function archiveRule(database,{userId,ruleId}) {return database.query('UPDATE import_categorization_rules SET archived_at=now(),updated_at=now() WHERE user_id=$1 AND id=$2 AND archived_at IS NULL',[userId,ruleId])}

export function createStatement(pool,{userId,input}) {return withTransaction(pool,async client=>{
  const accountId=readId(input.accountId,'Account'),from=date(input.periodFrom),through=date(input.periodThrough)
  if(through<from)throw fail('Statement end must not precede its start')
  const account=(await client.query(`SELECT a.*,la.account_class FROM accounts a JOIN ledger_accounts la ON la.id=a.ledger_account_id WHERE a.user_id=$1 AND a.id=$2 AND a.archived_at IS NULL AND a.type IN ('checking','savings','credit_card') FOR UPDATE`,[userId,accountId])).rows[0]
  if(!account)throw fail('Choose an active checking, savings, or credit-card account')
  const prior=(await client.query(`SELECT v.period_through,v.closing_balance_minor FROM account_statements s JOIN LATERAL(SELECT * FROM account_statement_versions x WHERE x.statement_id=s.id ORDER BY version_number DESC LIMIT 1)v ON true WHERE s.user_id=$1 AND s.account_id=$2 ORDER BY v.period_through DESC LIMIT 1`,[userId,accountId])).rows[0]
  const opening=parseMoney(input.openingBalance,{allowNegative:true,allowZero:true}),closing=parseMoney(input.closingBalance,{allowNegative:true,allowZero:true})
  if(prior&&from<=databaseDate(prior.period_through))throw fail('Statement periods must be added in chronological order',409)
  if(prior&&opening!==BigInt(prior.closing_balance_minor))throw fail('Opening balance must equal the preceding statement closing balance',409)
  const statement=(await client.query('INSERT INTO account_statements(user_id,account_id) VALUES($1,$2) RETURNING id',[userId,accountId])).rows[0]
  await client.query(`INSERT INTO account_statement_versions(user_id,statement_id,version_number,period_from,period_through,opening_balance_minor,closing_balance_minor,notes) VALUES($1,$2,1,$3,$4,$5,$6,$7)`,[userId,statement.id,from,through,opening.toString(),closing.toString(),readText(input.notes,{label:'Notes',required:false,maxLength:2000})])
  return statement.id
})}

export function importBatch(pool,{userId,statementId,profileId,filename,buffer}) {return withTransaction(pool,async client=>{
  const [statement,profile]=await Promise.all([findStatement(client,userId,statementId,{forUpdate:true}),findProfile(client,userId,profileId)])
  if(!statement)throw fail('Statement not found',404);if(!profile||profile.archived_at)throw fail('Import profile not found',404)
  if(statement.status!=='open'&&statement.status!=='reopened')throw fail('Closed statements cannot accept imports',409)
  if(profile.account_class!==statement.account_class)throw fail('This profile is not compatible with the statement account')
  const text=decodeStatementBuffer(buffer,profile.encoding),delimiter=profile.delimiter==='tab'?'\t':profile.delimiter,{headers,rows}=parseDelimited(text,delimiter),fileHash=sha256(buffer)
  const mapping={...profile.mapping,dateFormat:profile.date_format,decimalSeparator:profile.decimal_separator,amountMode:profile.amount_mode,ledgerDateField:profile.ledger_date_field,signMultiplier:profile.sign_multiplier}
  const normalized=rows.map((row,index)=>{try{return normalizeStatementRow(row,mapping,{accountClass:statement.account_class})}catch(error){throw fail(`Row ${index+2}: ${error.message}`)}})
  for(const row of normalized)if(row.ledgerDate<databaseDate(statement.period_from)||row.ledgerDate>databaseDate(statement.period_through))throw fail('Every ledger date must fall inside the statement period')
  let batch
  try {batch=(await client.query(`INSERT INTO statement_import_batches(user_id,statement_id,profile_id,filename,file_hash,headers,row_count) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id`,[userId,statementId,profileId,String(filename||'statement.csv').slice(0,255),fileHash,JSON.stringify(headers),normalized.length])).rows[0]}
  catch(error){if(error.code==='23505')throw fail('This exact file has already been imported into the statement',409);throw error}
  for(let index=0;index<normalized.length;index++){const row=normalized[index]
    try{await client.query(`INSERT INTO statement_import_rows(user_id,statement_id,batch_id,account_id,source_ordinal,transaction_date,posting_date,ledger_date,description,normalized_description,external_id,account_effect_minor,running_balance_minor,row_fingerprint)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,[userId,statementId,batch.id,statement.account_id,index+1,row.transactionDate,row.postingDate,row.ledgerDate,row.description,row.normalizedDescription,row.externalId,row.accountEffectMinor.toString(),row.runningBalanceMinor?.toString()??null,rowFingerprint(statement.account_id,row)])}
    catch(error){if(error.code==='23505')throw fail(`Row ${index+2} repeats an external transaction ID already imported for this account`,409);throw error}}
  return {batchId:batch.id,rowCount:normalized.length}
})}

export async function saveReview(database,{userId,rowId,input}) {
  const row=await findRow(database,userId,rowId);if(!row)throw fail('Imported row not found',404)
  if(!['open','reopened'].includes(row.statement_status)||['resolved','duplicate','ignored'].includes(row.status))throw fail('This row cannot be reviewed',409)
  const resolution=input.resolution
  if(!['match','post','transfer','scheduled','duplicate','ignore'].includes(resolution))throw fail('Choose a resolution')
  let transactionId=null,destination=null,pairedRowId=null,kind=null,splits=null
  if(resolution==='match')transactionId=readId(input.transactionId,'Transaction')
  let scheduledSeriesId=null,scheduledOccurrenceDate=null
  if(resolution==='scheduled'){scheduledSeriesId=readId(input.scheduledSeriesId,'Scheduled transaction');scheduledOccurrenceDate=date(input.scheduledOccurrenceDate)}
  if(resolution==='transfer'){pairedRowId=input.pairedRowId?readId(input.pairedRowId,'Paired row'):null;destination=pairedRowId?null:readId(input.destinationAccountId,'Destination account')}
  if(resolution==='post'){
    kind=['income','expense'].includes(input.kind)?input.kind:null;if(!kind)throw fail('Choose income or expense')
    const ids=asArray(input.categoryId),amounts=asArray(input.splitAmount);if(!ids.length||ids.length!==amounts.length)throw fail('Add complete category splits')
    splits=ids.map((id,index)=>({categoryId:readId(id,'Category'),amount:String(amounts[index]??'')}))
  }
  await database.query(`INSERT INTO statement_import_row_reviews(row_id,user_id,resolution,transaction_id,paired_row_id,scheduled_series_id,scheduled_occurrence_date,kind,category_splits,destination_account_id,note) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
    ON CONFLICT(row_id) DO UPDATE SET resolution=excluded.resolution,transaction_id=excluded.transaction_id,paired_row_id=excluded.paired_row_id,scheduled_series_id=excluded.scheduled_series_id,scheduled_occurrence_date=excluded.scheduled_occurrence_date,kind=excluded.kind,category_splits=excluded.category_splits,destination_account_id=excluded.destination_account_id,note=excluded.note,updated_at=now()`,[rowId,userId,resolution,transactionId,pairedRowId,scheduledSeriesId,scheduledOccurrenceDate,kind,splits?JSON.stringify(splits):null,destination,readText(input.note,{label:'Note',required:false,maxLength:2000})])
  await database.query("UPDATE statement_import_rows SET status='reviewed' WHERE user_id=$1 AND id=$2",[userId,rowId])
}

export function resolveRows(pool,{userId,statementId,rowIds,timeZone}) {return withTransaction(pool,async client=>{
  const statement=await findStatement(client,userId,statementId,{forUpdate:true});if(!statement)throw fail('Statement not found',404);if(!['open','reopened'].includes(statement.status))throw fail('Statement is not open',409)
  const ids=asArray(rowIds).map(value=>readId(value,'Imported row'));if(!ids.length)throw fail('Select at least one reviewed row')
  const processed=new Set()
  for(const rowId of ids){if(processed.has(String(rowId)))continue;const row=await findRow(client,userId,rowId,{forUpdate:true});if(!row||String(row.statement_id)!==String(statementId))throw fail('Imported row not found',404);if(row.status!=='reviewed')throw fail('Every selected row must be reviewed',409)
    let action,transactionId=null
    if(row.resolution==='match'){
      const candidate=(await client.query(`SELECT t.id,CASE WHEN $4='liability' THEN -le.amount_minor ELSE le.amount_minor END effect FROM transactions t JOIN ledger_entries le ON le.transaction_id=t.id AND le.ledger_account_id=$3 LEFT JOIN transactions rev ON rev.reversal_of_transaction_id=t.id AND rev.status='posted' WHERE t.user_id=$1 AND t.id=$2 AND t.status='posted' AND t.kind<>'reversal' AND rev.id IS NULL`,[userId,row.review_transaction_id,row.ledger_account_id,row.account_class])).rows[0]
      if(!candidate||BigInt(candidate.effect)!==BigInt(row.account_effect_minor))throw fail('Matched transaction must have the exact account effect',409)
      transactionId=candidate.id;action='matched'
    } else if(row.resolution==='post'){
      const total=BigInt(row.account_effect_minor)<0n?-BigInt(row.account_effect_minor):BigInt(row.account_effect_minor)
      const input={kind:row.review_kind,transactionDate:databaseDate(row.ledger_date),description:row.description,notes:row.review_note??'',accountId:String(row.account_id),totalAmount:`${total/100n}.${String(total%100n).padStart(2,'0')}`,categoryId:row.category_splits.map(x=>String(x.categoryId)),splitAmount:row.category_splits.map(x=>x.amount)}
      const expected=row.account_class==='asset'?(row.review_kind==='income'?1n:-1n):(row.review_kind==='expense'?1n:-1n)
      if(BigInt(row.account_effect_minor)*expected<=0n)throw fail('The selected transaction kind conflicts with the imported account direction')
      const journal=await prepareJournal(client,{userId,input,timeZone});transactionId=await postJournal(client,journal);action='posted'
    } else if(row.resolution==='scheduled'){
      const occurrence=await occurrenceFor(client,{userId,seriesId:row.scheduled_series_id,date:databaseDate(row.scheduled_occurrence_date)});if(!occurrence||String(occurrence.version.account_id)!==String(row.account_id)||!['income','expense'].includes(occurrence.version.kind))throw fail('Scheduled occurrence is no longer compatible',409)
      const latest=await latestOccurrenceAction(client,userId,row.scheduled_series_id,databaseDate(row.scheduled_occurrence_date),{forUpdate:true});if(latest&&latest.action!=='reopened'&&!(latest.effective_reversal_id&&['posted','matched'].includes(latest.action)))throw fail('Scheduled occurrence is already resolved',409)
      const total=BigInt(row.account_effect_minor)<0n?-BigInt(row.account_effect_minor):BigInt(row.account_effect_minor),expected=row.account_class==='asset'?(occurrence.version.kind==='income'?1n:-1n):(occurrence.version.kind==='expense'?1n:-1n);if(BigInt(row.account_effect_minor)*expected<=0n)throw fail('Scheduled occurrence direction conflicts with the imported row')
      let splits=occurrence.version.splits.map(split=>({categoryId:split.category_id,amountMinor:BigInt(split.amount_minor)}));if(total!==BigInt(occurrence.version.amount_minor)){if(splits.length!==1)throw fail('Review category splits for an adjusted multi-category occurrence');splits=[{...splits[0],amountMinor:total}]}
      const input={kind:occurrence.version.kind,transactionDate:databaseDate(row.ledger_date),description:row.description,notes:row.review_note??'',accountId:String(row.account_id),totalAmount:`${total/100n}.${String(total%100n).padStart(2,'0')}`,categoryId:splits.map(split=>String(split.categoryId)),splitAmount:splits.map(split=>`${split.amountMinor/100n}.${String(split.amountMinor%100n).padStart(2,'0')}`)}
      const journal=await prepareJournal(client,{userId,input,timeZone});transactionId=await postJournal(client,journal);await addOccurrenceAction(client,{userId,seriesId:row.scheduled_series_id,date:databaseDate(row.scheduled_occurrence_date),action:'posted',transactionId,note:'Resolved from imported statement evidence'});action='scheduled'
    } else if(row.resolution==='transfer'){
      let pair=null,destinationId=row.destination_account_id
      if(row.paired_row_id){pair=await findRow(client,userId,row.paired_row_id,{forUpdate:true});if(!pair||!['pending','reviewed'].includes(pair.status))throw fail('The paired imported row is no longer available',409);const left=row.account_class==='liability'?-BigInt(row.account_effect_minor):BigInt(row.account_effect_minor),right=pair.account_class==='liability'?-BigInt(pair.account_effect_minor):BigInt(pair.account_effect_minor);if(left!==-right)throw fail('Paired transfer rows must have opposite ledger effects');destinationId=pair.account_id}
      const destination=(await client.query(`SELECT a.id,a.ledger_account_id FROM accounts a WHERE a.user_id=$1 AND a.id=$2 AND a.archived_at IS NULL`,[userId,destinationId])).rows[0];if(!destination||String(destination.id)===String(row.account_id))throw fail('Choose another active account')
      const total=BigInt(row.account_effect_minor)<0n?-BigInt(row.account_effect_minor):BigInt(row.account_effect_minor),outflow=BigInt(row.account_effect_minor)<0n
      const input={kind:'transfer',transactionDate:databaseDate(row.ledger_date),description:row.description,notes:row.review_note??'',totalAmount:`${total/100n}.${String(total%100n).padStart(2,'0')}`,sourceAccountId:String(outflow?row.account_id:destination.id),destinationAccountId:String(outflow?destination.id:row.account_id)}
      const journal=await prepareJournal(client,{userId,input,timeZone});transactionId=await postJournal(client,journal);action='transferred'
      if(pair){await client.query("INSERT INTO statement_import_row_actions(user_id,row_id,action,transaction_id,paired_row_id,note) VALUES($1,$2,'transferred',$3,$4,$5)",[userId,pair.id,transactionId,row.id,row.review_note]);await client.query("UPDATE statement_import_rows SET status='resolved' WHERE id=$1",[pair.id]);processed.add(String(pair.id))}
    } else if(row.resolution==='duplicate')action='duplicate';else if(row.resolution==='ignore')action='ignored';else throw fail('Review the row before resolving it',409)
    await client.query('INSERT INTO statement_import_row_actions(user_id,row_id,action,transaction_id,note) VALUES($1,$2,$3,$4,$5)',[userId,row.id,action,transactionId,row.review_note])
    await client.query('UPDATE statement_import_rows SET status=$3 WHERE user_id=$1 AND id=$2',[userId,row.id,['duplicate','ignored'].includes(action)?action:'resolved'])
    processed.add(String(row.id))
  }return ids.length
})}

export function closeStatement(pool,{userId,statementId,note}) {return withTransaction(pool,async client=>{
  const statement=await findStatement(client,userId,statementId,{forUpdate:true});if(!statement)throw fail('Statement not found',404);if(!['open','reopened'].includes(statement.status))throw fail('Statement cannot be closed',409)
  const rows=(await client.query('SELECT status,account_effect_minor FROM statement_import_rows WHERE user_id=$1 AND statement_id=$2',[userId,statementId])).rows
  if(!rows.length||rows.some(row=>!['resolved','duplicate','ignored'].includes(row.status)))throw fail('Resolve every imported row before closing the statement',409)
  const invalidLinks=(await client.query(`SELECT count(*)::integer AS count FROM statement_import_rows row JOIN LATERAL(SELECT action.* FROM statement_import_row_actions action WHERE action.row_id=row.id ORDER BY action.id DESC LIMIT 1)link ON true
    WHERE row.statement_id=$1 AND link.transaction_id IS NOT NULL AND EXISTS(SELECT 1 FROM transactions reversal WHERE reversal.reversal_of_transaction_id=link.transaction_id AND reversal.status='posted')`,[statementId])).rows[0].count
  if(invalidLinks)throw fail('Reopen and repair rows whose linked transactions were reversed',409)
  const equation=reconciliationEquation({openingBalanceMinor:statement.opening_balance_minor,closingBalanceMinor:statement.closing_balance_minor,effects:rows.filter(row=>row.status!=='duplicate').map(row=>row.account_effect_minor)})
  if(!equation.reconciled)throw fail('The statement cannot close while its balance difference is not zero',409)
  await client.query("UPDATE account_statements SET status='closed',updated_at=now() WHERE id=$1",[statementId]);await client.query("INSERT INTO statement_reconciliation_actions(user_id,statement_id,action,difference_minor,note) VALUES($1,$2,'closed',0,$3)",[userId,statementId,readText(note,{label:'Note',required:false,maxLength:2000})]);return true
})}

export function reopenStatement(pool,{userId,statementId,note}) {return withTransaction(pool,async client=>{const statement=await findStatement(client,userId,statementId,{forUpdate:true});if(!statement)throw fail('Statement not found',404);if(!['closed','broken'].includes(statement.status))throw fail('Only closed or broken statements can be reopened',409);await client.query("UPDATE account_statements SET status='reopened',updated_at=now() WHERE id=$1",[statementId]);await client.query("INSERT INTO statement_reconciliation_actions(user_id,statement_id,action,note) VALUES($1,$2,'reopened',$3)",[userId,statementId,readText(note,{label:'Note',required:false,maxLength:2000})]);return true})}

export function reopenRow(pool,{userId,rowId,note}) {return withTransaction(pool,async client=>{const row=await findRow(client,userId,rowId,{forUpdate:true});if(!row)throw fail('Imported row not found',404);if(row.statement_status!=='reopened'||!['resolved','duplicate','ignored'].includes(row.status))throw fail('Reopen the statement before reopening a resolved row',409);await client.query("INSERT INTO statement_import_row_actions(user_id,row_id,action,note) VALUES($1,$2,'reopened',$3)",[userId,rowId,readText(note,{label:'Note',required:false,maxLength:2000})]);await client.query("UPDATE statement_import_rows SET status='pending' WHERE id=$1",[rowId]);await client.query('DELETE FROM statement_import_row_reviews WHERE row_id=$1',[rowId]);return row.statement_id})}
