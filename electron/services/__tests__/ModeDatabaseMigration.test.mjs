import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dbPath = path.resolve(__dirname, '../../db/DatabaseManager.ts');
const dbSource = fs.readFileSync(dbPath, 'utf8');
const distRoot = path.resolve(__dirname, '../../../dist-electron/electron');
const databaseModule = await import(pathToFileURL(path.join(distRoot, 'db/DatabaseManager.js')).href);
const modeContextModule = await import(pathToFileURL(path.join(distRoot, 'services/ModeDefaultContexts.js')).href);
const legacyKeywordModule = await import(pathToFileURL(path.join(distRoot, 'db/legacyIntentKeywordDefaults.js')).href);
const keywordDefaultsModule = await import(pathToFileURL(path.join(distRoot, 'llm/IntentKeywordDefaults.js')).href);

const { DatabaseManager } = databaseModule;
const { getDefaultModeCustomContext, LEGACY_DEFAULT_MODE_CUSTOM_CONTEXT_BY_TEMPLATE } = modeContextModule;
const LEGACY_FDE_DEFAULT_CUSTOM_CONTEXT = '你是 FDE 现场交付副驾驶。优先澄清客户工作流、系统边界、数据流、权限、安全合规、上线约束和成功标准。回答时先讲技术可行性与验证路径，再给出最小下一步；不要跳过未知项或替客户假设环境。';

function runFromV26(customContext) {
  return runFromVersion(26, customContext);
}

function runFromV29(customContext) {
  return runFromVersion(29, customContext);
}

function runFromVersion(version, customContext) {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE modes (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      template_type TEXT NOT NULL DEFAULT 'general',
      custom_context TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE meetings (
      id TEXT PRIMARY KEY
    );
    CREATE TABLE transcripts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      meeting_id TEXT,
      FOREIGN KEY(meeting_id) REFERENCES meetings(id) ON DELETE CASCADE
    );
    CREATE TABLE mode_intent_keywords (
      id TEXT PRIMARY KEY,
      mode_id TEXT NOT NULL,
      intent TEXT NOT NULL,
      keywords_csv TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(mode_id, intent)
    );
    CREATE TABLE speaker_profile_stats (profile_id TEXT PRIMARY KEY);
  `);
  db.pragma(`user_version = ${version}`);
  db.prepare('INSERT INTO modes (id, name, template_type, custom_context, is_active) VALUES (?, ?, ?, ?, 1)')
    .run('mode_fde_default', 'FDE', 'fde', customContext);

  const manager = Object.create(DatabaseManager.prototype);
  manager.db = db;
  manager.runMigrations();

  return db.prepare('SELECT custom_context FROM modes WHERE id = ?').get('mode_fde_default').custom_context;
}

function runSalesIntentKeywordMigration() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE modes (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      template_type TEXT NOT NULL DEFAULT 'general',
      custom_context TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE mode_intent_keywords (
      id TEXT PRIMARY KEY,
      mode_id TEXT NOT NULL,
      intent TEXT NOT NULL,
      keywords_csv TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(mode_id, intent)
    );
    CREATE TABLE speaker_profile_stats (profile_id TEXT PRIMARY KEY);
    CREATE TABLE meetings (id TEXT PRIMARY KEY);
    CREATE TABLE transcripts (id INTEGER PRIMARY KEY, meeting_id TEXT);
  `);
  db.pragma('user_version = 36');
  db.prepare('INSERT INTO modes (id, name, template_type) VALUES (?, ?, ?)').run('sales-default', 'Sales', 'sales');
  db.prepare('INSERT INTO modes (id, name, template_type) VALUES (?, ?, ?)').run('sales-custom', 'Sales Custom', 'sales');
  const insert = db.prepare('INSERT INTO mode_intent_keywords (id, mode_id, intent, keywords_csv) VALUES (?, ?, ?, ?)');
  insert.run('pricing-default', 'sales-default', 'sales_pricing_objection', 'too expensive,too pricey,too high,out of budget,not in budget,can.t afford,discount,do better on price,lower the price,reduce the price,太贵,价格高,价格太高,报价太高,超出预算,预算不够,预算不足,能不能便宜,便宜点,打个折,有折扣吗');
  insert.run('quote-default', 'sales-default', 'sales_quote_request', 'quote,pricing,proposal,commercial terms,send pricing,send proposal,send quote,what does it cost,报价单,方案报价,商务条款,发报价,给报价,发方案,发 proposal,模块多少钱,维护费多少钱');
  insert.run('technical-default', 'sales-default', 'sales_technical_requirements', 'API,SSO,SAML,OAuth,SCIM,security,deployment,production,sandbox,integration,architecture,technical requirements,API 接口,SSO,单点登录,安全,部署,生产环境,沙盒,集成,技术需求,技术要求,架构要求,对接方式');
  insert.run('pricing-custom', 'sales-custom', 'sales_pricing_objection', '客户自定义价格词');

  const manager = Object.create(DatabaseManager.prototype);
  manager.db = db;
  manager.runMigrations();
  return db;
}

describe('Mode database migrations', () => {
  test('v26 -> v27 migration backfills shipped default custom contexts and upgrades legacy FDE default copy', () => {
    assert.match(
      dbSource,
      /if\s*\(\s*version\s*<\s*27\s*\)/,
      'DatabaseManager must register a v27 migration for default mode custom contexts',
    );
    const v27Block = dbSource.match(/if\s*\(\s*version\s*<\s*27\s*\)[\s\S]*?user_version\s*=\s*27/);
    assert.ok(v27Block, 'v27 migration block must exist');
    assert.match(v27Block[0], /DEFAULT_MODE_CUSTOM_CONTEXT_BY_TEMPLATE/);
    assert.match(v27Block[0], /UPDATE\s+modes\s+SET\s+custom_context\s*=\s*\?/i);
    assert.match(v27Block[0], /TRIM\s*\(\s*custom_context\s*\)\s*=\s*''/i);
    assert.match(v27Block[0], /custom_context\s+IS\s+NULL/i);
    assert.match(v27Block[0], /isLegacyDefaultModeCustomContext/);
    for (const modeType of ['general', 'sales', 'fde', 'recruiting', 'team-meet', 'looking-for-work', 'technical-interview', 'lecture']) {
      assert.match(v27Block[0], new RegExp(modeType), `v27 migration must cover ${modeType}`);
    }
  });

  test('v27 migration upgrades legacy default FDE custom_context to the canonical manufacturing profile', () => {
    const migrated = runFromV26(LEGACY_FDE_DEFAULT_CUSTOM_CONTEXT);
    assert.equal(migrated, getDefaultModeCustomContext('fde'));
    assert.match(migrated, /工业软件售前/);
    assert.match(migrated, /QMS/);
    assert.match(migrated, /AI Agent/);
  });

  test('v27 migration preserves user-authored FDE custom_context', () => {
    const custom = '客户当前只关心 MES 对接和工厂网络隔离，先别展开 PLM/QMS 全量讨论。';
    const migrated = runFromV26(custom);
    assert.equal(migrated, custom);
  });

  test('v29 -> v30 migration upgrades legacy FDE default context after v27 has already passed', () => {
    assert.match(
      dbSource,
      /if\s*\(\s*version\s*<\s*30\s*\)/,
      'DatabaseManager must register a v30 one-time correction for legacy FDE default context',
    );
    const v30Block = dbSource.match(/if\s*\(\s*version\s*<\s*30\s*\)[\s\S]*?user_version\s*=\s*30/);
    assert.ok(v30Block, 'v30 migration block must exist');
    assert.match(v30Block[0], /isLegacyDefaultModeCustomContext/);
    assert.match(v30Block[0], /getDefaultModeCustomContext\('fde'\)/);

    const migrated = runFromV29(LEGACY_FDE_DEFAULT_CUSTOM_CONTEXT);
    assert.equal(migrated, getDefaultModeCustomContext('fde'));
    assert.match(migrated, /工业软件售前、技术服务与咨询 FDE/);
    assert.doesNotMatch(migrated, /FDE 现场交付副驾驶/);
  });

  test('v29 -> v30 migration preserves user-authored FDE custom_context', () => {
    const custom = '客户当前只关心 MES 对接和工厂网络隔离，先别展开 PLM/QMS 全量讨论。';
    const migrated = runFromV29(custom);
    assert.equal(migrated, custom);
  });

  test('v22 -> v23 migration creates per-mode intent keyword defaults', () => {
    assert.match(
      dbSource,
      /if\s*\(\s*version\s*<\s*23\s*\)/,
      'DatabaseManager must register a v23 migration for mode intent keywords',
    );
    const v23Block = dbSource.match(/if\s*\(\s*version\s*<\s*23\s*\)[\s\S]*?user_version\s*=\s*23/);
    assert.ok(v23Block, 'v23 migration block must exist');
    assert.match(v23Block[0], /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+mode_intent_keywords/i);
    assert.match(v23Block[0], /UNIQUE\s*\(\s*mode_id\s*,\s*intent\s*\)/i);
    assert.match(v23Block[0], /FOREIGN\s+KEY\s*\(\s*mode_id\s*\)\s+REFERENCES\s+modes\s*\(\s*id\s*\)\s+ON\s+DELETE\s+CASCADE/i);
    assert.match(v23Block[0], /DEFAULT_INTENT_KEYWORDS_BY_TEMPLATE/);
    assert.match(v23Block[0], /INSERT\s+OR\s+IGNORE\s+INTO\s+mode_intent_keywords/i);
  });

  test('v36 -> v37 upgrades only unchanged shipped Sales intent defaults', () => {
    const db = runSalesIntentKeywordMigration();
    const rows = db.prepare('SELECT mode_id, intent, keywords_csv FROM mode_intent_keywords ORDER BY mode_id, intent').all();
    const value = (modeId, intent) => rows.find((row) => row.mode_id === modeId && row.intent === intent)?.keywords_csv;

    assert.match(value('sales-default', 'sales_pricing_objection'), /折扣最低能到什么程度/);
    assert.match(value('sales-default', 'sales_quote_request'), /产品多少钱/);
    assert.match(value('sales-default', 'sales_quote_request'), /怎么收费/);
    assert.match(value('sales-default', 'sales_technical_requirements'), /实施周期通常多久/);
    assert.match(value('sales-default', 'sales_technical_requirements'), /上线和数据迁移有什么风险/);
    assert.equal(value('sales-custom', 'sales_pricing_objection'), '客户自定义价格词');
    assert.equal(db.pragma('user_version', { simple: true }), 41);
  });

  test('v38 -> v39 upgrades the unchanged manufacturing FDE default context and keeps custom text', () => {
    const manufacturingDefault = LEGACY_DEFAULT_MODE_CUSTOM_CONTEXT_BY_TEMPLATE.fde
      .find((context) => context.includes('制造业 PLM / QMS / 企业 AI Agent 部署 FDE'));
    assert.ok(manufacturingDefault, 'previous FDE default must be registered as legacy');
    assert.equal(runFromVersion(38, manufacturingDefault), getDefaultModeCustomContext('fde'));
    const custom = '本场只聊 Abaqus 非线性接触。';
    assert.equal(runFromVersion(38, custom), custom);
  });

  test('v38 -> v39 tightens only unchanged shipped intent keyword defaults', () => {
    const { LEGACY_INTENT_KEYWORD_DEFAULTS_V39 } = legacyKeywordModule;
    const { DEFAULT_INTENT_KEYWORDS_BY_TEMPLATE } = keywordDefaultsModule;
    const legacy = (templateType, intent) => LEGACY_INTENT_KEYWORD_DEFAULTS_V39
      .find(([type, name]) => type === templateType && name === intent)[2];
    const current = (templateType, intent) => DEFAULT_INTENT_KEYWORDS_BY_TEMPLATE[templateType]
      .find((row) => row.intent === intent).keywordsCsv;

    const db = new Database(':memory:');
    db.exec(`
      CREATE TABLE modes (id TEXT PRIMARY KEY, name TEXT NOT NULL, template_type TEXT NOT NULL DEFAULT 'general',
        custom_context TEXT NOT NULL DEFAULT '', is_active INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
      CREATE TABLE mode_intent_keywords (id TEXT PRIMARY KEY, mode_id TEXT NOT NULL, intent TEXT NOT NULL,
        keywords_csv TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(mode_id, intent));
      CREATE TABLE speaker_profile_stats (profile_id TEXT PRIMARY KEY);
      CREATE TABLE meetings (id TEXT PRIMARY KEY);
      CREATE TABLE transcripts (id INTEGER PRIMARY KEY, meeting_id TEXT);
    `);
    db.pragma('user_version = 38');
    db.prepare('INSERT INTO modes (id, name, template_type) VALUES (?, ?, ?)').run('fde-default', 'FDE', 'fde');
    db.prepare('INSERT INTO modes (id, name, template_type) VALUES (?, ?, ?)').run('team-default', 'Team', 'team-meet');
    const insert = db.prepare('INSERT INTO mode_intent_keywords (id, mode_id, intent, keywords_csv) VALUES (?, ?, ?, ?)');
    insert.run('fde-risk', 'fde-default', 'fde_risk', legacy('fde', 'fde_risk'));
    insert.run('fde-next', 'fde-default', 'fde_next_step', '用户自定义下一步词');
    insert.run('team-risk', 'team-default', 'capture_risk', legacy('team-meet', 'capture_risk'));

    const manager = Object.create(DatabaseManager.prototype);
    manager.db = db;
    manager.runMigrations();

    const value = (id) => db.prepare('SELECT keywords_csv FROM mode_intent_keywords WHERE id = ?').get(id).keywords_csv;
    assert.equal(value('fde-risk'), current('fde', 'fde_risk'));
    assert.equal(value('team-risk'), current('team-meet', 'capture_risk'));
    assert.equal(value('fde-next'), '用户自定义下一步词');
    assert.doesNotMatch(value('fde-risk'), /(?:^|,)(?:risk|风险|依赖)(?:,|$)/);
    assert.equal(db.pragma('user_version', { simple: true }), 41);
  });

  test('v39 -> v41 keeps legacy content and changes the version on edit and replacement', t => {
    const db = new Database(':memory:');
    t.after(() => db.close());
    db.exec(`
      CREATE TABLE mode_reference_files(id TEXT PRIMARY KEY, mode_id TEXT, file_name TEXT, content TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
      CREATE TABLE mode_reference_file_metadata(reference_file_id TEXT PRIMARY KEY, doc_subtype TEXT);
      CREATE TABLE speaker_profile_stats(profile_id TEXT PRIMARY KEY);
      CREATE TABLE transcripts(id INTEGER PRIMARY KEY);
      INSERT INTO mode_reference_files(id, mode_id, file_name, content) VALUES ('a','mode','paper','old');
      INSERT INTO mode_reference_file_metadata VALUES ('a','private');
    `);
    db.pragma('user_version = 39');
    const manager = Object.assign(Object.create(DatabaseManager.prototype), {db});
    manager.runMigrations();
    assert.equal(db.pragma('user_version', {simple:true}),41);
    const current=()=>manager.getReferenceFiles('mode',[],['a'],true)[0].content_version;
    assert.equal(manager.getReferenceFiles('mode')[0].content,'old');
    const original=current();
    assert.equal(original,'');
    assert.deepEqual(manager.getReferenceFiles('mode',['private'],['a'],true),[]);
    assert.deepEqual(manager.getReferenceFiles('other',[],['a'],true),[]);
    db.prepare("UPDATE mode_reference_files SET content = ? WHERE id = 'a'").run('changed');
    const edited=current();
    assert.notEqual(edited,original);
    db.prepare("INSERT OR REPLACE INTO mode_reference_files(id,mode_id,file_name,content) VALUES ('a','mode','paper',?)").run('old');
    const replaced=current();
    assert.notEqual(replaced,original);
    assert.notEqual(replaced,edited);
    assert.deepEqual(manager.getReferenceFiles('mode',[],['a'],true),[{id:'a',content_version:replaced}]);
  });

  test('a skipped version write rolls back reference edits and replacements after the v40 upgrade', t => {
    const db = new Database(':memory:');
    t.after(() => db.close());
    db.exec(`
      CREATE TABLE mode_reference_files(id TEXT PRIMARY KEY, mode_id TEXT, file_name TEXT, content TEXT,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP, content_version TEXT NOT NULL DEFAULT '');
      CREATE INDEX idx_mode_reference_file_versions ON mode_reference_files(mode_id,id,content_version);
      INSERT INTO mode_reference_files(id,mode_id,file_name,content,content_version)
        VALUES ('a','mode','paper','original','v40');
      CREATE TRIGGER mode_reference_file_version_update AFTER UPDATE OF content ON mode_reference_files
      BEGIN
        UPDATE mode_reference_files SET content_version = 'v40-edited' WHERE id = NEW.id;
      END;
      CREATE TRIGGER mode_reference_file_version_insert AFTER INSERT ON mode_reference_files
      BEGIN
        UPDATE mode_reference_files SET content_version = 'v40-inserted' WHERE id = NEW.id;
      END;
    `);
    db.pragma('user_version = 40');
    const manager = Object.assign(Object.create(DatabaseManager.prototype), {db});
    manager.migrateReferenceContentVersions();
    db.exec(`CREATE TRIGGER skip_content_version BEFORE UPDATE OF content_version ON mode_reference_files
      BEGIN SELECT RAISE(IGNORE); END;`);
    const read = () => db.prepare("SELECT content,content_version FROM mode_reference_files WHERE id = 'a'").get();
    const edit = db.prepare("UPDATE mode_reference_files SET content = ? WHERE id = 'a'");
    const replace = db.prepare("INSERT OR REPLACE INTO mode_reference_files(id,mode_id,file_name,content) VALUES ('a','mode','paper',?)");
    const original = read();
    assert.throws(() => edit.run('uncommitted edit'), /version write failed/i);
    assert.deepEqual(read(),original);
    assert.throws(() => replace.run('uncommitted replacement'), /version write failed/i);
    assert.deepEqual(read(),original);
    db.exec('DROP TRIGGER skip_content_version');
    assert.equal(edit.run('new version').changes,1);
    assert.equal(read().content,'new version');
    assert.notEqual(read().content_version,original.content_version);
  });

  test('v21 -> v22 migration is registered for FDE seed backfill', () => {
    assert.match(
      dbSource,
      /if\s*\(\s*version\s*<\s*22\s*\)/,
      'DatabaseManager must register a v22 migration for existing databases',
    );
  });

  test('v22 migration inserts the FDE template mode when missing', () => {
    const v22Block = dbSource.match(/if\s*\(\s*version\s*<\s*22\s*\)[\s\S]*?user_version\s*=\s*22/);
    assert.ok(v22Block, 'v22 migration block must exist');
    assert.match(v22Block[0], /const\s+defaultFdeModeId\s*=\s*'mode_fde_default'/);
    assert.match(v22Block[0], /template_type\s*=\s*\?[\s\S]*'fde'/s);
    assert.match(v22Block[0], /INSERT\s+OR\s+IGNORE\s+INTO\s+modes[\s\S]*defaultFdeModeId/s);
  });

  test('v22 migration seeds FDE note sections for migrated databases', () => {
    const v22Block = dbSource.match(/if\s*\(\s*version\s*<\s*22\s*\)[\s\S]*?user_version\s*=\s*22/);
    assert.ok(v22Block, 'v22 migration block must exist');
    for (const title of ['客户目标', '现场工作流', '痛点与阻塞', '系统与数据约束', '方案假设', '风险与未知项', '行动项']) {
      assert.match(v22Block[0], new RegExp(title), `v22 migration must seed FDE section: ${title}`);
    }
  });

  test('v22 migration preserves an existing FDE mode instead of recreating it', () => {
    const v22Block = dbSource.match(/if\s*\(\s*version\s*<\s*22\s*\)[\s\S]*?user_version\s*=\s*22/);
    assert.ok(v22Block, 'v22 migration block must exist');
    assert.match(
      v22Block[0],
      /const\s+existingFdeMode\s*=[\s\S]*SELECT\s+id\s+FROM\s+modes\s+WHERE\s+template_type\s*=\s*\?/s,
      'v22 migration must query for an existing FDE mode first',
    );
    assert.match(
      v22Block[0],
      /if\s*\(\s*!\s*existingFdeMode\s*\)\s*\{[\s\S]*INSERT\s+OR\s+IGNORE\s+INTO\s+modes/s,
      'v22 migration must insert the default FDE mode only when no FDE mode exists',
    );
    assert.doesNotMatch(
      v22Block[0],
      /UPDATE\s+modes[\s\S]*template_type\s*=\s*['"]fde['"]|DELETE\s+FROM\s+modes/i,
      'v22 migration must not overwrite or delete existing FDE modes',
    );
  });

  test('v22 migration preserves existing FDE note sections and remains idempotent', () => {
    const v22Block = dbSource.match(/if\s*\(\s*version\s*<\s*22\s*\)[\s\S]*?user_version\s*=\s*22/);
    assert.ok(v22Block, 'v22 migration block must exist');
    assert.match(
      v22Block[0],
      /const\s+hasSection\s*=[\s\S]*SELECT\s+id\s+FROM\s+mode_note_sections\s+WHERE\s+mode_id\s*=\s*\?/s,
      'v22 migration must check whether FDE sections already exist',
    );
    assert.match(
      v22Block[0],
      /if\s*\(\s*!\s*hasSection\s*\)\s*\{[\s\S]*INSERT\s+OR\s+IGNORE\s+INTO\s+mode_note_sections/s,
      'v22 migration must seed sections only when the FDE mode has no existing sections',
    );
    assert.doesNotMatch(
      v22Block[0],
      /DELETE\s+FROM\s+mode_note_sections|UPDATE\s+mode_note_sections/i,
      'v22 migration must not overwrite or delete existing FDE note sections',
    );
  });
});
