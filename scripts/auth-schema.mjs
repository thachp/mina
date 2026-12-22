import {Miniflare,convertV4MiniflareOptions} from "miniflare";
import {writeFile} from "node:fs/promises";
import {getMigrations} from "better-auth/db/migration";
import {authOptions} from "../src/index.js";
const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:"export default {}",d1Databases:["DB"]}));
try{
  const env={DB:await mf.getD1Database("DB"),BASE_URL:"http://localhost:8787",BETTER_AUTH_SECRET:"synthetic-local-schema-generation-only"};
  const migration=await getMigrations(authOptions(env));
  await writeFile(new URL("../migrations/0001_auth.sql",import.meta.url),(await migration.compileMigrations())+"\n");
}finally{await mf.dispose();}
