/**
 * The trusted TypeORM child, copied verbatim into the worker's read-only runner mount
 * and never run on the host. It builds its own DataSource: no project data-source
 * file, ormconfig or .env is read. A migration may import `typeorm` and files inside
 * the migration folder, nothing else. One child per database: PostgreSQL, MySQL and
 * MariaDB differ only in the driver they load, the connection they open and how they
 * read the names already applied.
 */
import {
  classifyKnexMysqlWorkerReportedFailure,
  classifyKnexWorkerReportedFailure,
} from "../knex/knex_worker_observation.mjs";
import { TYPEORM_MIGRATION_FILE } from "../../../runtime/migrations/native/typeorm/typeorm_history.mjs";

export const TYPEORM_WORKER_APPLICATION_NAME = "rehearsal-typeorm-worker";

/** What differs between the databases; each value is trusted program text. */
interface ChildDatabase {
  /** Turns a failure into the one number the bootstrap forwards. */
  readonly classify: (error: unknown) => number;
  /** The driver's variable name, which the DataSource options refer to. */
  readonly driver: string;
  /** The DataSource options that name the server, the account and the driver. */
  readonly connection: string;
  /**
   * Statements that refuse when an applied migration's recorded name differs from
   * its class's: a renamed class would otherwise run again.
   */
  readonly appliedNames: string;
}

const childSource = ({
  classify,
  driver,
  connection,
  appliedNames,
}: ChildDatabase) => String.raw`
import {createRequire,registerHooks} from 'node:module';
import {readdirSync,writeSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
${classify.toString()}
const report=(stage,error)=>{try{writeSync(3,Buffer.from([stage,${classify.name}(error)]));}catch{}};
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
 const ${driver}=createRequire(c.driverDirectory+'/package.json')(c.driverDirectory);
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
 const source=new typeorm.DataSource({${connection},entities:[],subscribers:[],migrations:classes,migrationsTableName:'migrations',migrationsTransactionMode:'all',migrationsRun:false,synchronize:false,dropSchema:false,logging:false});
 stage=3;
 await source.initialize();
 try{
  // An applied migration keeps its recorded name; a renamed class would run again.
  ${appliedNames}
  await source.runMigrations({transaction:'all'});
 }catch(error){report(3,error);throw error;}finally{stage=4;await source.destroy();}
}catch(error){report(stage,error);process.exitCode=1;}
`;

export const TYPEORM_WORKER_CHILD_SOURCE = childSource({
  classify: classifyKnexWorkerReportedFailure,
  driver: "pg",
  connection: `type:'postgres',host:'/tmp/rehearsal-pg',port:5432,username:c.user,password:c.password,database:c.database,ssl:false,applicationName:'${TYPEORM_WORKER_APPLICATION_NAME}',connectTimeoutMS:5000,poolSize:1,driver:pg`,
  appliedNames: `const [{present}]=await source.query("select to_regclass('public.migrations') is not null as present");
  if(present)for(const row of await source.query('select "timestamp"::text as stamp,name from public.migrations')){if(named.has(row.stamp)&&named.get(row.stamp)!==row.name)throw refuse();}`,
});

/**
 * TypeORM's child for MySQL or MariaDB, with the driver type TypeORM has for that
 * engine. Like Knex's it connects over the worker's own loopback interface, declines
 * local file loading and gives the worker's name. TypeORM 0.3 would otherwise look for
 * the older `mysql` package first, so it is told which package the driver is. A
 * ledger that isn't there yet is error 1146 on both engines.
 */
export const typeormMysqlWorkerChildSource = (engine: "mysql" | "mariadb") => {
  if (engine !== "mysql" && engine !== "mariadb")
    throw new Error("TypeORM worker engine is unsupported.");
  return childSource({
    classify: classifyKnexMysqlWorkerReportedFailure,
    driver: "mysql2",
    connection: `type:'${engine}',host:'127.0.0.1',port:3306,username:c.user,password:c.password,database:c.database,connectTimeout:5000,poolSize:1,flags:['-LOCAL_FILES'],extra:{connectAttributes:{program_name:'${TYPEORM_WORKER_APPLICATION_NAME}'}},driver:mysql2,...(version.startsWith('0.')?{connectorPackage:'mysql2'}:{})`,
    appliedNames: `let applied=[];
  try{applied=await source.query('select cast(m.timestamp as char) as stamp,m.name as name from migrations m');}catch(error){if(error?.errno!==1146)throw error;}
  for(const row of applied){if(named.has(row.stamp)&&named.get(row.stamp)!==row.name)throw refuse();}`,
  });
};
