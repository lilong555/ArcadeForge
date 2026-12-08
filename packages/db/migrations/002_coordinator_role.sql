ALTER TABLE agent_runs DROP CONSTRAINT agent_runs_role_check;
ALTER TABLE agent_runs ADD CONSTRAINT agent_runs_role_check
  CHECK (role IN ('coordinator', 'architect', 'builder', 'visual_critic', 'repairer'));
