ALTER TABLE chat_messages
  ADD COLUMN parent_message_id uuid,
  ADD COLUMN history_source_id uuid,
  ADD COLUMN history_mode text CHECK (history_mode IN ('edit', 'continue')),
  ADD CONSTRAINT chat_messages_game_id_id UNIQUE (game_id, id),
  ADD CONSTRAINT chat_messages_parent_same_game FOREIGN KEY (game_id, parent_message_id) REFERENCES chat_messages(game_id, id),
  ADD CONSTRAINT chat_messages_source_same_game FOREIGN KEY (game_id, history_source_id) REFERENCES chat_messages(game_id, id),
  ADD CONSTRAINT chat_messages_history_pair CHECK ((history_source_id IS NULL) = (history_mode IS NULL)),
  ADD CONSTRAINT chat_messages_parent_not_self CHECK (parent_message_id IS DISTINCT FROM id);

-- Existing conversations follow their actual version ancestry.
UPDATE chat_messages message SET parent_message_id = parent.id
FROM generation_jobs job, chat_messages parent
WHERE message.job_id = job.id AND message.role = 'user'
  AND parent.game_id = message.game_id AND parent.role = 'assistant' AND parent.version_id = job.base_version_id;

UPDATE chat_messages message SET parent_message_id = parent.id
FROM chat_messages parent
WHERE message.role = 'assistant' AND parent.role = 'user'
  AND message.job_id = parent.job_id AND message.game_id = parent.game_id;

CREATE INDEX chat_messages_parent ON chat_messages(game_id, parent_message_id);
CREATE UNIQUE INDEX chat_messages_job_role ON chat_messages(job_id, role) WHERE job_id IS NOT NULL;
