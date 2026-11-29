-- rbac-policy 0003 (story 3.4): which membership an assignment was made in.
-- member_since copies the member's mw_members.joined_at when the role is assigned. A brick permission granted through
-- the role counts only while the user is still a member with that same joined_at, so removing a member and inviting them
-- again drops every assignment they had. Assignments made before this migration have no value; for them the grant
-- counts only if assigned_at is at or after the current membership's joined_at.
ALTER TABLE rbac_role_assignments ADD COLUMN member_since TEXT;
