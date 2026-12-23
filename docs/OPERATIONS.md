# Running: mini-redis

## 1. Container Deployment (Docker)

`mini-redis` includes a multi-stage Docker build with built-in health check probes:

```bash
# Build the image
docker build -t mini-redis:local .

# Run with persistent volume and exposed metrics
docker run -d \
  --name mini-redis \
  -p 127.0.0.1:6379:6379 \
  -p 127.0.0.1:9121:9121 \
  -v mini_redis_data:/data \
  -e REDIS_PASSWORD=choose-a-password \
  mini-redis:local
```

Data is kept in `/data`. The metrics port has no password, so do not open it to the internet.

---

## 2. Kubernetes Deployment (`k8s/deployment.yaml`)

Create the password secret first:
```bash
kubectl create secret generic mini-redis-auth --from-literal=password=<your password>
kubectl apply -f k8s/deployment.yaml
```

The manifest has:
- One replica that is stopped before a new one starts, because two servers must not share an AOF
- A readiness probe on `:9121/healthz` and a liveness probe on the Redis port
- Prometheus scrape annotations on `:9121/metrics`
- PersistentVolumeClaim for durable storage
- A non-root user, a read-only root filesystem and a 200 MB `maxmemory`

---

## 3. Prometheus Observability & Alerting

### Metric Scraping Configuration
Add this scrape job to your `prometheus.yml`:
```yaml
scrape_configs:
  - job_name: 'mini-redis'
    static_configs:
      - targets: ['mini-redis-service:9121']
    metrics_path: '/metrics'
    scrape_interval: 10s
```

### Key Production Alerts
1. **Saturation Alert (`mini_redis_connected_clients > 8000`)**: Indicates connection leak or client pool misconfiguration.
2. **Eviction Spike (`rate(mini_redis_evicted_keys_total[5m]) > 100`)**: Database approaching `maxmemory` limit.
3. **Health check failing (`/healthz` returns 503)**: The AOF cannot be written. Check free disk space.

---

## 4. Graceful Shutdown & Connection Draining

When receiving `SIGINT` or `SIGTERM`:
1. Server stops accepting new client connections.
2. Client connections are closed.
3. In-flight AOF buffers are flushed and `fsync`ed to physical disk.
4. Background timers (TTL scheduler, sync intervals) are stopped.
5. Sockets and HTTP metrics listeners are closed.
