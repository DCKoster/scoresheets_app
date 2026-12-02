CREATE TABLE shared_seat_members (
  group_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  participant_id TEXT NOT NULL,
  position INTEGER NOT NULL CHECK (position IN (0, 1)),
  user_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  PRIMARY KEY (group_id, session_id, participant_id, position),
  UNIQUE (group_id, session_id, user_id),
  FOREIGN KEY (group_id, session_id, participant_id)
    REFERENCES session_participants(group_id, session_id, participant_id) ON DELETE CASCADE,
  FOREIGN KEY (group_id, user_id) REFERENCES group_members(group_id, user_id)
);
