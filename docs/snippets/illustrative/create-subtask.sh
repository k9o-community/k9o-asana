# Illustrative: shows the shape of the call. Replace the placeholders for your project.
curl -i -X POST "<gateway-url>/@<project-slug>/functions/asana_create_subtask/invoke" \
  -H "Authorization: Bearer $K9O_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"payload":{"parentTaskGid": "<task-gid>", "params": {"name": "<task-name>"}}}'
