/**
 * The trusted TypeORM child, copied verbatim into the worker's read-only runner mount
 * and never run on the host. It builds its own DataSource: no project data-source
 * file, ormconfig or .env is read. A migration may import `typeorm` and files inside
 * the migration folder, nothing else.
 */
import { classifyKnexWorkerReportedFailure } from "../knex/knex_worker_observation.mjs";
import { TYPEORM_MIGRATION_FILE } from "../../../runtime/migrations/native/typeorm/typeorm_history.mjs";

export const TYPEORM_WORKER_APPLICATION_NAME = "rehearsal-typeorm-worker";

export const TYPEORM_WORKER_CHILD_SOURCE = String.raw`
import {createRequire,registerHooks} from 'node:module';
import {readdirSync,writeSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
${classifyKnexWorkerReportedFailure.toString()}
const report=(stage,error)=>{try{writeSync(3,Buffer.from([stage,classifyKnexWorkerReportedFailure(error)]));}catch{}};
const refuse=()=>Object.assign(new Error('Migration refused.'),{code:'REHEARSAL_MIGRATION_REFUSED'});
let input=Buffer.alloc(0);
for await(const chunk of process.stdin){if(input.length+chunk.length>8192){report(1,null);process.exit(1);}input=Buffer.concat([input,chunk]);}
let stage=1;
try{
 const c=JSON.parse(input.toString('utf8'));input.fill(0);
 stage=2;
 const load=createRequire(c.typeormDirectory+'/package.json');
 const version=load(c.typeormDirectory+'/package.json').version;
 const entry=load.resolve(c.typeormDirectory);
 const inputs=pathToFileURL('/inputs/').href,sdk=pathToFileURL('/sdk/').href,orm=pathToFileURL(entry).href;
 registerHooks({resolve(specifier,context,next){
  if(specifier==='typeorm')return{url:orm,format:'commonjs',shortCircuit:true};
  if(specifier.startsWith('node:'))return next(specifier,context);
  const parent=context.parentURL;
  if(typeof parent==='string'&&parent.startsWith(sdk)){const r=next(specifier,context);if(r.url.startsWith('node:')||r.url.startsWith(sdk))return r;}
  if(specifier.startsWith(inputs)&&!specifier.slice(inputs.length).includes('..'))return next(specifier,context);
  if(/^[.][.]?[/]/.test(specifier)&&typeof parent==='string'&&parent.startsWith(inputs)){const r=next(specifier,context);if(r.url.startsWith(inputs))return r;}
  throw refuse();
 }});
 const typeorm=load(c.typeormDirectory);
 const pg=createRequire(c.driverDirectory+'/package.json')(c.driverDirectory);
 const pattern=${TYPEORM_MIGRATION_FILE.toString()};
 const files=readdirSync('/inputs').filter(f=>pattern.test(f)).sort();
 if(!files.length)throw refuse();
 const classes=[],named=new Map();
 for(const file of files){
  const stamp=String(Number.parseInt(file.slice(0,13),10));
  const module=await import(inputs+file);
  const found=new Set();
  for(const value of Object.values(module)){
   if(typeof value==='function')found.add(value);
   else if(value&&typeof value==='object')for(const inner of Object.values(value))if(typeof inner==='function')found.add(inner);
  }
  if(found.size!==1)throw refuse();
  const [Migration]=found;
  const instance=new Migration();
  // TypeORM 0.3 reads an empty name as missing; 1.x keeps it.
  const name=version.startsWith('0.')?(instance.name||Migration.name):(instance.name??Migration.name);
  if(typeof name!=='string'||!/^[A-Za-z_$][A-Za-z0-9_$]{0,240}$/.test(name)||String(Number.parseInt(name.slice(-13),10))!==stamp||named.has(stamp))throw refuse();
  if(instance.transaction!==undefined)throw refuse();
  named.set(stamp,name);
  classes.push(Migration);
 }
 const source=new typeorm.DataSource({type:'postgres',host:'/tmp/rehearsal-pg',port:5432,username:c.user,password:c.password,database:c.database,ssl:false,applicationName:'${TYPEORM_WORKER_APPLICATION_NAME}',connectTimeoutMS:5000,poolSize:1,driver:pg,entities:[],subscribers:[],migrations:classes,migrationsTableName:'migrations',migrationsTransactionMode:'all',migrationsRun:false,synchronize:false,dropSchema:false,logging:false});
 stage=3;
 await source.initialize();
 try{
  // An applied migration keeps its recorded name; a renamed class would run again.
  const [{present}]=await source.query("select to_regclass('public.migrations') is not null as present");
  if(present)for(const row of await source.query('select "timestamp"::text as stamp,name from public.migrations')){if(named.has(row.stamp)&&named.get(row.stamp)!==row.name)throw refuse();}
  await source.runMigrations({transaction:'all'});
 }catch(error){report(3,error);throw error;}finally{stage=4;await source.destroy();}
}catch(error){report(stage,error);process.exitCode=1;}
`;
