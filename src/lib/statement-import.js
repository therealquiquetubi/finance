import {createHash} from 'node:crypto'

export const IMPORT_LIMITS=Object.freeze({fileSize:5*1024*1024,rows:10000,columns:100,cellBytes:4096,previewRows:50})

export function decodeStatementBuffer(buffer,encoding='utf8'){
  if(!Buffer.isBuffer(buffer))throw new Error('Statement file must be a buffer')
  if(buffer.length>IMPORT_LIMITS.fileSize)throw new Error('Statement file cannot exceed 5 MiB')
  if(buffer.includes(0))throw new Error('Statement files cannot contain NUL bytes')
  if(!['utf8','windows-1252'].includes(encoding))throw new Error('Choose UTF-8 or Windows-1252 encoding')
  let text=new TextDecoder(encoding==='utf8'?'utf-8':'windows-1252',{fatal:true}).decode(buffer)
  if(text.charCodeAt(0)===0xfeff)text=text.slice(1)
  return text.replaceAll('\r\n','\n').replaceAll('\r','\n')
}

export function parseDelimited(text,delimiter=','){
  if(![',',';','\t'].includes(delimiter))throw new Error('Choose comma, semicolon, or tab delimiter')
  const rows=[];let row=[],cell='',quoted=false
  const pushCell=()=>{if(Buffer.byteLength(cell)>IMPORT_LIMITS.cellBytes)throw new Error('A statement cell exceeds 4 KiB');row.push(cell);cell=''}
  const pushRow=()=>{pushCell();if(row.length>IMPORT_LIMITS.columns)throw new Error('Statement files cannot exceed 100 columns');rows.push(row);row=[];if(rows.length>IMPORT_LIMITS.rows+1)throw new Error('Statement files cannot exceed 10,000 data rows')}
  for(let index=0;index<text.length;index++){const character=text[index]
    if(quoted){if(character==='"'&&text[index+1]==='"'){cell+='"';index++}else if(character==='"')quoted=false;else cell+=character}
    else if(character==='"'){if(cell.length)throw new Error('Malformed CSV quoting');quoted=true}
    else if(character===delimiter)pushCell();else if(character==='\n')pushRow();else cell+=character}
  if(quoted)throw new Error('Malformed CSV quoting')
  if(cell.length||row.length)pushRow()
  while(rows.length&&rows.at(-1).every((value)=>!value.trim()))rows.pop()
  if(rows.length<2)throw new Error('Statement must contain a header and at least one row')
  const width=rows[0].length;if(!width||rows.some((value)=>value.length!==width))throw new Error('Every statement row must have the same number of columns')
  const headers=rows[0].map((value)=>value.trim());if(headers.some((value)=>!value))throw new Error('Statement headers cannot be blank')
  const normalized=headers.map(normalizeText);if(new Set(normalized).size!==normalized.length)throw new Error('Statement headers must be unique')
  return {headers,rows:rows.slice(1)}
}

export function normalizeText(value){return String(value??'').normalize('NFKC').trim().replace(/\s+/g,' ').toLowerCase()}

export function parseImportedDate(value,format){const text=String(value??'').trim();let year,month,day
  if(format==='YYYY-MM-DD')([year,month,day]=text.split('-'));else if(format==='DD/MM/YYYY')([day,month,year]=text.split('/'));else if(format==='MM/DD/YYYY')([month,day,year]=text.split('/'));else throw new Error('Choose a supported date format')
  if(!year||!month||!day)throw new Error(`Invalid statement date: ${text}`);const output=`${String(year).padStart(4,'0')}-${String(month).padStart(2,'0')}-${String(day).padStart(2,'0')}`,parsed=new Date(`${output}T00:00:00Z`)
  if(Number.isNaN(parsed.valueOf())||parsed.toISOString().slice(0,10)!==output)throw new Error(`Invalid statement date: ${text}`);return output}

export function parseImportedMoney(value,decimal=','){let text=String(value??'').trim().replace(/[$€£MXN\s]/gi,'');let negative=false
  if(/^\(.*\)$/.test(text)){negative=true;text=text.slice(1,-1)}if(text.startsWith('-')){negative=true;text=text.slice(1)}
  if(decimal===',')text=text.replaceAll('.','').replace(',','.');else if(decimal==='.')text=text.replaceAll(',','');else throw new Error('Choose dot or comma decimal notation')
  if(!/^\d+(?:\.\d{1,2})?$/.test(text))throw new Error(`Invalid statement amount: ${value}`)
  const [whole,fraction='']=text.split('.');let result=BigInt(whole)*100n+BigInt(fraction.padEnd(2,'0'));return negative?-result:result
}

function column(row,index){return index===null||index===undefined||index===''?null:row[Number(index)]}
export function normalizeStatementRow(row,mapping,{accountClass}){
  const postingDate=parseImportedDate(column(row,mapping.postingDateColumn),mapping.dateFormat),transactionRaw=column(row,mapping.transactionDateColumn)
  const transactionDate=transactionRaw?parseImportedDate(transactionRaw,mapping.dateFormat):postingDate
  let sourceAmount
  if(mapping.amountMode==='signed')sourceAmount=parseImportedMoney(column(row,mapping.amountColumn),mapping.decimalSeparator)
  else {const debit=column(row,mapping.debitColumn)?.trim()?parseImportedMoney(column(row,mapping.debitColumn),mapping.decimalSeparator):0n,credit=column(row,mapping.creditColumn)?.trim()?parseImportedMoney(column(row,mapping.creditColumn),mapping.decimalSeparator):0n;if(debit&&credit)throw new Error('A row cannot contain both debit and credit');sourceAmount=credit-debit}
  let effect=sourceAmount*BigInt(mapping.signMultiplier??1);if(accountClass==='liability')effect=-effect
  const description=String(column(row,mapping.descriptionColumn)??'').trim();if(!description)throw new Error('Statement description is required')
  const externalId=column(row,mapping.externalIdColumn)?.trim()||null,runningRaw=column(row,mapping.runningBalanceColumn)
  const runningBalance=runningRaw?.trim()?parseImportedMoney(runningRaw,mapping.decimalSeparator):null
  return {transactionDate,postingDate,ledgerDate:mapping.ledgerDateField==='posting'?postingDate:transactionDate,description,normalizedDescription:normalizeText(description),externalId,
    accountEffectMinor:effect,runningBalanceMinor:runningBalance,sourceFields:Object.fromEntries(row.map((value,index)=>[String(index),value]))}
}

export const sha256=(value)=>createHash('sha256').update(value).digest('hex')
export function rowFingerprint(accountId,row){return sha256([accountId,row.postingDate,row.accountEffectMinor,row.normalizedDescription].join('|'))}

export function reconciliationEquation({openingBalanceMinor,closingBalanceMinor,effects}){const activity=effects.reduce((sum,value)=>sum+BigInt(value),0n),expected=BigInt(openingBalanceMinor)+activity,difference=BigInt(closingBalanceMinor)-expected
  return {activityMinor:activity,expectedClosingMinor:expected,differenceMinor:difference,reconciled:difference===0n}}

export function ruleMatches(rule,row){const description=normalizeText(row.description);if(rule.direction==='inflow'&&BigInt(row.accountEffectMinor)<=0n)return false;if(rule.direction==='outflow'&&BigInt(row.accountEffectMinor)>=0n)return false
  const amount=BigInt(row.accountEffectMinor)<0n?-BigInt(row.accountEffectMinor):BigInt(row.accountEffectMinor);if(rule.minimumMinor!==null&&amount<BigInt(rule.minimumMinor))return false;if(rule.maximumMinor!==null&&amount>BigInt(rule.maximumMinor))return false
  const value=normalizeText(rule.pattern);return rule.matchType==='prefix'?description.startsWith(value):description.includes(value)}

export function rankLedgerCandidate(row,candidate){const days=Math.abs((Date.parse(`${row.ledgerDate}T00:00:00Z`)-Date.parse(`${candidate.transactionDate}T00:00:00Z`))/86400000)
  if(days>7||BigInt(candidate.accountEffectMinor)!==BigInt(row.accountEffectMinor))return null
  const words=new Set(normalizeText(row.description).split(' ')),candidateWords=new Set(normalizeText(candidate.description).split(' '));let overlap=0;for(const word of words)if(candidateWords.has(word))overlap++
  return {days,score:100-days*10+overlap*5}
}
