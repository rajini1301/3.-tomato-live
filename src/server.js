
services:
  - type: web
    name: tomato-live
    runtime: docker
    plan: free
    healthCheckPath: /health
    envVars:
      - { key: DB_FILE, value: "/data/tomato.db" }
      - { key: JWT_SECRET, generateValue: true }
      - { key: WEBHOOK_SECRET, sync: false }
      - { key: EVAL_HOOKS, value: "true" }
      - { key: ADMIN_PASSWORD, sync: false }
      - { key: DEMO_PASSWORD, sync: false }
