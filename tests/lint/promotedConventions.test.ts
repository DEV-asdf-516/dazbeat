import { resolve } from 'node:path';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';
import { requireDefined } from '../../src/invariant.js';

const eslint = new ESLint({ cwd: resolve(import.meta.dirname, '../..') });
const STATE = 'src/game/main/state/mainMenu.ts';
const SCENE = 'src/game/main/MainScene.ts';
const REPOSITORY = 'pocketbase/lib/profile/repository.ts';
const HOOK = 'pocketbase/pb_hooks/profile.pb.js';

async function lint(filePath: string, source: string) {
  const [result] = await eslint.lintText(source, { filePath });
  const messages = requireDefined(result, 'The source must be linted', filePath).messages;
  expect(messages.filter((message) => message.fatal)).toEqual([]);
  return messages.map((message) => message.ruleId);
}

describe('default convention rules', () => {
  it.each([
    [STATE, "import '../../ranking/RankingController.js';", 'dazbeat/import-boundaries'],
    [STATE, "import 'node:fs';", 'dazbeat/import-boundaries'],
    [STATE, 'export const today = new Date();', 'dazbeat/model-shape'],
    [STATE, 'class Count { n=1; } export const count=new Count();', 'dazbeat/model-shape'],
    [
      SCENE,
      'export class MainScene {screen={render:(before:{hp:number}, after:{hp:number})=>before.hp===after.hp};}',
      'dazbeat/game-boundaries',
    ],
    [
      SCENE,
      'export class MainScene {run(scene: Phaser.Scene) {scene.make.graphics();}}',
      'dazbeat/game-boundaries',
    ],
    [
      SCENE,
      'export class MainScene {run(){filterChangedRegions(readers, prev, next);}}',
      'dazbeat/game-boundaries',
    ],
    [
      'src/game/ui/view/widgets/ConfirmDialog.ts',
      'export class ConfirmDialog { close(){createCloseIconButton();} }',
      'dazbeat/game-boundaries',
    ],
    [
      'src/game/main/MainController.ts',
      "import Phaser from 'phaser';",
      'dazbeat/import-boundaries',
    ],
    [
      'src/game/main/MainController.ts',
      "import './view/NoticeBoard.js';",
      'dazbeat/import-boundaries',
    ],
    [SCENE, "import '../../i18n/messages/ko.js';", 'dazbeat/import-boundaries'],
    ['src/backend/auth.ts', "import '../i18n/createI18n.js';", 'dazbeat/import-boundaries'],
    [
      'src/backend/auth.ts',
      'export const get = (input: string | null) => input as string;',
      '@typescript-eslint/no-unsafe-type-assertion',
    ],
    [
      REPOSITORY,
      "ctx.db.select(count(USERS.id).as('total')).from(USERS).fetchFirst();",
      'dazbeat/repository-queries',
    ],
    [
      REPOSITORY,
      "ctx.db.select(count().as('users')).from(USERS).fetchOne();",
      'dazbeat/repository-queries',
    ],
    [
      REPOSITORY,
      'ctx.db.select(USERS.id).from(USERS).where(compileFilter(condition)).fetch();',
      'dazbeat/repository-queries',
    ],
    [REPOSITORY, "ctx.db.select('id').from('users').fetch();", 'dazbeat/repository-queries'],
    [
      REPOSITORY,
      'export function readDate(value:string){return Date.parse(value);}',
      'dazbeat/repository-queries',
    ],
    [
      REPOSITORY,
      'export function readTitle(){return fn.substr(SONGS.title,1,2);}',
      'dazbeat/repository-queries',
    ],
    [
      REPOSITORY,
      'export function readRule(){return sql`WHERE id = 1 LIMIT 1`;}',
      'dazbeat/repository-queries',
    ],
    [
      REPOSITORY,
      "export function readRecord(tx:JsvmContext){return tx.records.findByIds(USERS,['id'])[0];}",
      'dazbeat/pocketbase-flows',
    ],
    [
      REPOSITORY,
      'export function saveName(tx:JsvmContext){return tx.records.create(USERS,{}).id;}',
      'dazbeat/pocketbase-flows',
    ],
    [
      'pocketbase/lib/profile/dto.ts',
      'export class RequestError extends Error {}',
      'dazbeat/pocketbase-flows',
    ],
    [
      'src/backend/songLoader.ts',
      'export function toSong(row: {title:string}) {return row.title;}',
      'dazbeat/model-shape',
    ],
    [
      'pocketbase/lib/account/service.ts',
      "import {deleteUser} from './repository.js'; export function checkProfile(){deleteUser(tx,user);}",
      'dazbeat/pocketbase-flows',
    ],
    [HOOK, "onRecordCreate((e)=>e.record.getString('title'));", 'dazbeat/pocketbase-flows'],
    [
      HOOK,
      'onRecordCreate((e)=>e.app.runInTransaction((txApp)=>{ save(createContext(e.app)); e.next(); }));',
      'dazbeat/pocketbase-flows',
    ],
    [
      HOOK,
      "onRecordCreate((e)=>e.app.findCollectionByNameOrId('users'));",
      'pb/prefer-typed-fields',
    ],
    [HOOK, "onRecordCreate((e)=>e.app.findRecordById(USERS, 'id'));", 'pb/layer-boundaries'],
    [HOOK, 'const extra=1; onRecordCreate((e)=>save(e,extra));', 'pb/no-hook-outer-scope'],
    [
      'pocketbase/pb_migrations/2000000000_added.js',
      "const extra=require('./file.js');",
      'pb/migration-isolation',
    ],
    [
      STATE,
      'export function same(a:Point,b:Point){return a.x===b.x && a.y===b.y;} interface Point { x:number; y:number; }',
      'dazbeat/shared-helpers',
    ],
    [
      STATE,
      'export function bound(x:number){return Math.max(0,Math.min(x,1));}',
      'dazbeat/shared-helpers',
    ],
    [
      'src/storage/settings.ts',
      'export interface Duplicate {startsAtMs:number; endsAtMs:number;}',
      'dazbeat/model-shape',
    ],
    ['src/backend/auth.ts', 'export const expires=Date.now();', 'dazbeat/model-shape'],
    [
      'src/game/gameplay/GameplayController.ts',
      "import type { RhythmClock } from '../../audio/RhythmClock.js'; export function position(clock: RhythmClock){ const pos=clock.getRenderTimeMs(1); return pos; }",
      'dazbeat/model-shape',
    ],
    [STATE, '// TODO', 'dazbeat/directive-reason'],
    [STATE, 'export type Modes = {mode:1} | {mode:2};', 'dazbeat/model-shape'],
    ['src/backend/auth.ts', "import '../audio/RhythmClock.js';", 'dazbeat/import-boundaries'],
    ['src/time.ts', "import 'zod';", 'dazbeat/import-boundaries'],
    ['src/main.ts', "import '../pocketbase/lib/jsvm.js';", 'dazbeat/import-boundaries'],
    ['src/game/main/MainController.ts', 'export function load() {}', 'dazbeat/module-layout'],
    [STATE, 'export class Profile {}', 'dazbeat/module-layout'],
    [STATE, "export type Action = { tag: 'up' } | { tag: 'down' };", 'dazbeat/model-shape'],
    [STATE, 'export const result = { ok: true };', 'dazbeat/model-shape'],
    [STATE, 'export function move(direction: -1 | 1) { return direction; }', 'dazbeat/model-shape'],
    [STATE, 'export function read(raw: unknown) { return raw as number; }', 'dazbeat/model-shape'],
    [
      STATE,
      'export type Position = { x: number };',
      '@typescript-eslint/consistent-type-definitions',
    ],
    [STATE, 'export function Broken_Name() {}', '@typescript-eslint/naming-convention'],
    [STATE, 'export interface bad_type {}', '@typescript-eslint/naming-convention'],
    [STATE, 'export class Empty {}', '@typescript-eslint/no-extraneous-class'],
    [
      STATE,
      'export function pick(rows: number[]) { return rows[0]!; }',
      '@typescript-eslint/no-non-null-assertion',
    ],
    [STATE, 'export function score(row:{score:number}) { row.score++; }', 'no-param-reassign'],
    [
      STATE,
      'export function read(row:{count:number}) { return row?.count; }',
      '@typescript-eslint/no-unnecessary-condition',
    ],
    [STATE, 'export const events = new EventTarget();', 'no-restricted-syntax'],
    [STATE, 'export function now() { return Date.now(); }', 'no-restricted-properties'],
    [
      STATE,
      'export function read(value: unknown){ return typeof value === "string"; }',
      'dazbeat/shared-helpers',
    ],
    [
      STATE,
      'export function sizeOf(text:string){ return Array.from(text).length; }',
      'dazbeat/shared-helpers',
    ],
    [
      STATE,
      "export function trim(text:string){ return Array.from(text).slice(0,4).join(''); }",
      'dazbeat/shared-helpers',
    ],
    [
      STATE,
      'export function read(s:string):unknown {return JSON.parse(s);}',
      'dazbeat/shared-helpers',
    ],
    [
      STATE,
      'export function limit(x:number){return Math.min(3, Math.max(1,x));}',
      'dazbeat/shared-helpers',
    ],
    [
      STATE,
      'export function gap(a:number,b:number){return Math.abs(a-b);}',
      'dazbeat/shared-helpers',
    ],
    [
      STATE,
      'export function mix(a:number,b:number,t:number){return a+(b-a)*t;}',
      'dazbeat/shared-helpers',
    ],
    [
      STATE,
      'export function due(startMs:number,nowMs:number){return nowMs-startMs >= 100;}',
      'dazbeat/shared-helpers',
    ],
    [
      STATE,
      'declare function getPlayDurationMs():number; export function isCut(nowMs:number,startsAtMs:number){return nowMs+getPlayDurationMs() > startsAtMs;}',
      'dazbeat/shared-helpers',
    ],
    [
      STATE,
      'export function isDue(startedAtMs:number,delayMs:number,nowMs:number){return nowMs >= startedAtMs+delayMs;}',
      'dazbeat/shared-helpers',
    ],
    [
      STATE,
      'export function grow(rate:number,sec:number){return rate*sec*sec;}',
      'dazbeat/shared-helpers',
    ],
    [STATE, 'export function square(x:number){return x*x;}', 'dazbeat/shared-helpers'],
    [
      STATE,
      'export function square(x:number){return Math.pow(x,2);}',
      'prefer-exponentiation-operator',
    ],
    [
      'src/game/main/MainController.ts',
      "export class MainController { state: MenuState | { kind: 'closed' } = {kind:'closed'}; hold:number|null=1; tick(){ const { state } = this; if(this.hold!==null && state.kind==='open'){this.hold=state.count;} return this.hold; } } interface MenuState { kind: 'open'; count: number }",
      'dazbeat/open-guard',
    ],
    [
      'src/game/main/MainController.ts',
      "export class MainController { loaded: LoadedMenu | { kind: 'notLoaded' } = {kind:'notLoaded'}; hold:number|null=1; tick(){ const { loaded } = this; if(this.hold!==null && loaded.kind==='loaded'){this.hold=loaded.count;} return this.hold; } } interface LoadedMenu { kind: 'loaded'; count: number }",
      'dazbeat/open-guard',
    ],
    [STATE, "export const icon = '/assets/ui/test.png';", 'dazbeat/boundary-literals'],
    [
      STATE,
      'export function icon(name:string){ return `/assets/${name}.png`; }',
      'dazbeat/boundary-literals',
    ],
    [
      STATE,
      'export function failed(status:number){ return status === 404; }',
      'dazbeat/boundary-literals',
    ],
    [
      STATE,
      'export function warn(value:string){console.warn(`요청 실패 ${value}`);}',
      'no-restricted-syntax',
    ],
    [STATE, '// eslint-disable-next-line no-console\nconsole.log(1);', 'dazbeat/directive-reason'],
    ['vitest.config.ts', 'export default {test: {passWithNoTests: true}};', 'no-restricted-syntax'],
    [
      'src/backend/auth.ts',
      'export function call(pb:{ send():void }) { pb.send(); }',
      'no-restricted-syntax',
    ],
    [
      STATE,
      "import type { i18n as I18n } from 'i18next'; export function read(i18n:I18n){return i18n.t('key');}",
      'dazbeat/game-boundaries',
    ],
    [
      STATE,
      "import type { LocalSave } from '../../../storage/LocalSave.js'; export function read(save:LocalSave){return save.loadSettings();}",
      'dazbeat/game-boundaries',
    ],
    [
      SCENE,
      "import { MainController } from './MainController.js'; export class MainScene { create(){ const menu = new MainController(); menu.close(); } }",
      'dazbeat/scene-lifetime',
    ],
    [
      'src/backend/auth.ts',
      "import type PocketBase from 'pocketbase'; export function load(pb:PocketBase){return pb.collection('users');}",
      'dazbeat/sdk-access',
    ],
    [
      REPOSITORY,
      'export function readPage(){return ctx.db.select(USERS.id).offset(20).fetch();}',
      'dazbeat/pocketbase-flows',
    ],
    [
      REPOSITORY,
      'export function saveUser(){tx.records.create(USERS, {});}',
      'dazbeat/pocketbase-flows',
    ],
    [
      REPOSITORY,
      'export function readUsers(rows:string[]){return rows.map((row)=>({...row}));}',
      'dazbeat/pocketbase-flows',
    ],
    [
      'pocketbase/lib/profile/service.ts',
      "import type { JsvmContext } from 'pb-query/jsvm'; export function getUsers(ctx:JsvmContext){return ctx.records.findByIds(USERS, ['id']);}",
      'pb/layer-boundaries',
    ],
    [HOOK, 'const ctx = createContext($app);', 'dazbeat/pocketbase-flows'],
    [
      HOOK,
      "routerAdd('GET','/api/dazbeat/demo',(e)=> e.app.runInTransaction((txApp) => run(createContext(txApp))));",
      'dazbeat/pocketbase-flows',
    ],
    [
      HOOK,
      'const fail=(status,code,message)=>e.json(status,{code,message});',
      'dazbeat/pocketbase-flows',
    ],
    [HOOK, "fail(status,'BadKey',message);", 'dazbeat/pocketbase-flows'],
    [HOOK, 'e.json(400, {});', 'dazbeat/boundary-literals'],
    [
      SCENE,
      "import { MainController } from './MainController.js'; export class MainScene { menu?: MainController; create(){ this.menu = new MainController(); } }",
      'dazbeat/scene-lifetime',
    ],
    [
      SCENE,
      'export class MainScene {screen={render:({hp}:{hp:number}, after:{hp:number})=>hp===after.hp};}',
      'dazbeat/game-boundaries',
    ],
    [
      HOOK,
      "onRecordCreate((e)=>{ const user=e.auth; user.getString('title'); });",
      'dazbeat/pocketbase-flows',
    ],
    [
      'src/game/main/MainController.ts',
      'interface MenuEffect { kind: number } export class MainController { start(effect: MenuEffect){ this.follow(effect); } private follow(effect: MenuEffect): number { return effect.kind; } }',
      'dazbeat/controller-method-name',
    ],
    [
      'src/game/main/MainController.ts',
      'interface MenuEffect { kind: number } export class MainController { start(effect: MenuEffect){ this.runNext(effect); } private runNext(effect: MenuEffect): number { return effect.kind; } }',
      'dazbeat/controller-method-name',
    ],
    [
      'src/game/main/MainController.ts',
      'interface MenuEffect { kind: number } export class MainController { start(effect: MenuEffect){ this.run(effect); } private run(effect: MenuEffect): number { return effect.kind; } }',
      'dazbeat/controller-method-name',
    ],
  ])(
    'rejects %s — %s',
    async (file, code, rule) => {
      expect(await lint(file, code)).toContain(rule);
    },
    120_000,
  );

  it.each([
    [STATE, "export type Selection = {kind: 'song'} | {kind: 'album'};"],
    [STATE, 'export function first(values: Set<string>){return Array.from(values).length;}'],
    [STATE, "export function read(raw: string | number){return typeof raw === 'number';}"],
    [
      STATE,
      'export function compare(timeMs:number, offsetMs:number, endMs:number) {return timeMs-offsetMs <= endMs;}',
    ],
    [
      STATE,
      'export function shift(timeMs:number, offsetMs:number, startMs:number) {return timeMs+offsetMs >= startMs;}',
    ],
    [STATE, 'export function area(widthPx:number,heightPx:number) {return widthPx*heightPx;}'],
    [
      'src/game/main/MainController.ts',
      'export interface MainScreen { leave(): void } export class MainController { open:number|null=1; token:object|null=null; load(wait:(done:()=>void)=>void){ const token={}; this.token=token; wait(()=>{ const current=this.open; if(this.token===token && current!==null){this.open=current+1;} }); } }',
    ],
    [STATE, 'export function scale(count:number) {return 1+0.2*(count-1);}'],
    [
      STATE,
      "import {publicAssetUrl} from '../../../publicAsset.js'; export const icon = publicAssetUrl('/assets/ui/test.png');",
    ],
    [STATE, 'export const widthPx=400;'],
    [STATE, 'export function wallDay(atMs:number){return new Date(atMs).getUTCDay();}'],
    [
      SCENE,
      "import type Phaser from 'phaser'; export class MainScene {run(scene:Phaser.Scene){return scene.make.graphics({\nx:0,\nadd:false\n});}}",
    ],
    [
      SCENE,
      'export class MainScene {screen={render:(before:number,after:number)=>Math.max(before,after)};}',
    ],
    [STATE, 'export function getScale(unit:{t(value:number):number}){return unit.t(1);}'],
    [STATE, 'export function magnitude(x:number){ return Math.abs(-x); }'],
    [STATE, 'export function reflect(sign:1|-1,x:number){return sign*x;}'],
    [
      STATE,
      'export function same(a:Point,b:Point){return a.x===b.x && a.y===b.y;} interface Point { x:number; y:number; z:number; }',
    ],
    ['src/backend/auth.ts', 'export const acquiredAtMs=Date.now();'],
    [
      SCENE,
      "class TestController {close() {return 1;}} export class MainScene {create(events: {once(key:string, fn:()=>void):void}) { const temp=new TestController(); events.once('shutdown',()=>temp.close()); }}",
    ],
    [
      STATE,
      '// eslint-disable-next-line no-console -- 콘솔 출력 계약을 확인하기 위해 필요함\nconsole.log(1);',
    ],
    [
      HOOK,
      'onRecordCreate((e)=>e.app.runInTransaction((txApp)=>{ save(createContext(txApp)); e.app=txApp; e.next(); }));',
    ],
    [HOOK, 'const fail=(status,code,message)=>e.json(status,{status,code,message});'],
    [
      SCENE,
      'export class MainScene {load(){const request=new AbortController(); return request.signal;}}',
    ],
    [HOOK, "onRecordCreate((e)=>e.request.header.get('Origin'));"],
    [HOOK, "routerAdd('GET','/api/dazbeat/demo',(e)=>e.json(HTTP_STATUS.ok, {widthPx:400}));"],
    [
      'src/game/main/MainController.ts',
      'export interface MainScreen { leave(): void } interface MenuEffect { kind: number } export class MainController { start(effect: MenuEffect){ this.runEffect(effect); } private runEffect(effect: MenuEffect): number { return effect.kind; } }',
    ],
  ])(
    'allows %s — %s',
    async (file, code) => {
      expect(await lint(file, code)).toEqual([]);
    },
    120_000,
  );
});
