import Database from 'better-sqlite3'
import { readFileSync } from 'node:fs'

/** Banco anterior, independente do schema em construção. Deixar aberto para testar o WAL. */
export function legacyTabs(path: string) {
  const db = new Database(path)
  db.pragma('journal_mode = WAL')
  db.exec(readFileSync(new URL('../fixtures/schema-499b9db.sql', import.meta.url), 'utf8'))
  db.exec(`
    INSERT INTO projects(id,name,path,engines,claude_model,claude_effort) VALUES
      (11,'Loja','/fixture','["claude","futuro"]','modelo','high'),
      (22,'Loja','/fixture','["codex"]',NULL,NULL),
      (33,'Vazio','/fixture2',NULL,NULL,NULL);
    INSERT INTO sessions(local_id,project_id,engine,status,claude_session_id)
      VALUES ('s1',11,'codex','working','atual'),('s2',22,'codex','stopped','outra');
    INSERT INTO project_threads(project_id,engine,thread_id,seq)
      VALUES (11,'codex','atual',9),(11,'codex','antiga',3),(22,'codex','outra',2),(11,'kimi','esquecida',1);
    INSERT INTO terminal_state(project_id,engine,autostart,goal_criterion,goal_turns,resume_pending,limit_tries)
      VALUES (11,'codex',1,'meta',4,'s1',2);
    INSERT INTO tasks(from_project_id,from_engine,to_project_id,requested_engine,to_engine,description,status)
      VALUES (11,'claude',22,'codex','outro','teste','in_progress'),(NULL,NULL,11,NULL,NULL,'incerta','queued');
    INSERT INTO operator_queue(project_id,engine,position,text) VALUES (11,'codex',2,'segunda'),(11,'codex',1,'primeira');
    INSERT INTO operator_queue_state VALUES (11,'codex',1,'manual');
    INSERT INTO operator_marks(project_id,engine,quote,origin,state,created_at)
      VALUES (11,'codex','trecho','message','open','2026-01-01');
    INSERT INTO undo_notes VALUES (11,'codex','["a.ts"]');
    INSERT INTO undo_turns(local_id,project_id,engine,origin,snapshot) VALUES ('s1',11,'codex','operator','ok');
    INSERT INTO undo_runs(project_id,engine,kind,turn_ids,repo_key,files) VALUES (11,'codex','undo','[1]','repo','[]');
    INSERT INTO side_threads(id,project_id,engine) VALUES ('side',11,'codex');
    INSERT INTO visual_pages(id,project_id,engine,local_id,title,bytes,source) VALUES ('page',11,'codex','s1','p',1,'html');
    INSERT INTO schedules(project_id,name,task,cadence,engine)
      VALUES (11,'fixa','teste','daily','codex'),(11,'livre','teste','daily',NULL);
  `)
  return db
}
