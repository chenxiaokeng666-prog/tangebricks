# @tangebricks/dynamic-entities

Create, list, read, update and delete for every entity a blueprint declares, interpreted at run time from the
declaration (`createEntityRoutes({ entities })`). Mounted at `/api/<entity>` behind the workspace guard: every query is
bound to the verified workspace, only declared fields are accepted, and every value is a bound parameter.

## Permissions

Each write checks one permission with the sdk's `requirePermission` (story 3.4). The ids are stable and listed in the
catalog; across an app a permission is named `<brick>/<resource>.<action>`. Without rbac-policy the default roles
decide. With it, a custom role also passes only through an exact grant of that name (resource `<brick>/<resource>`,
action `<action>`), and only for a delegable permission: never for an owner-only one, nor one marked not delegable.

| Permission | What it allows | Default roles | Delegable |
| --- | --- | --- | --- |
| `dynamic-entities/entities.create` | Create a record of any declared entity | owner, admin, member | yes |
| `dynamic-entities/entities.update` | Update a record of any declared entity | owner, admin, member | yes |
| `dynamic-entities/entities.delete` | Delete a record of any declared entity | owner, admin, member | yes |
