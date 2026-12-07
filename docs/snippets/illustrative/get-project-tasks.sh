# Illustrative: shows the shape of the call. Replace the placeholders for your project.
curl -i -X POST "<gateway-url>/@<project-slug>/functions/asana_get_project_tasks/invoke" \
  -H "Authorization: Bearer $K9O_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"payload":{"projectGid": "<project-gid>", "limit": 50}}'
