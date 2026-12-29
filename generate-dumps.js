const fs = require('fs');
const path = require('path');

const OUT_DIR = path.join(__dirname, 'dumps');
const COUNT = 5;
const INTERVAL_MS = 5000;

function buildDump(index, timestamp) {
  const exec2State = index <= 3 ? 'BLOCKED (on object monitor)' : 'RUNNABLE';
  const exec2LockLine =
    index <= 3
      ? '\t- waiting to lock <0x000000071234abcd> (a java.lang.Object)'
      : '';

  return `${timestamp}
Full thread dump OpenJDK 64-Bit Server VM (17.0.9+9 mixed mode, sharing):

"http-nio-8080-exec-1" #31 daemon prio=5 os_prio=0 cpu=${(412 + index * 185).toFixed(2)}ms elapsed=120.45s tid=0x00007f8c12341000 nid=0x1a2b runnable  [0x00007f8c01100000]
   java.lang.Thread.State: RUNNABLE
\tat com.example.service.OrderService.processPayment(OrderService.java:84)
\t- locked <0x000000071234abcd> (a java.lang.Object)
\tat com.example.controller.OrderController.createOrder(OrderController.java:42)
\tat org.apache.tomcat.util.threads.ThreadPoolExecutor.runWorker(ThreadPoolExecutor.java:1191)
\tat java.lang.Thread.run(java.base@17.0.9/Thread.java:840)

"http-nio-8080-exec-2" #32 daemon prio=5 os_prio=0 cpu=${(18 + index * 4).toFixed(2)}ms elapsed=119.80s tid=0x00007f8c12342000 nid=0x1a2c ${exec2State}  [0x00007f8c01200000]
   java.lang.Thread.State: ${index <= 3 ? 'BLOCKED' : 'RUNNABLE'}
\tat com.example.service.OrderService.processPayment(OrderService.java:81)
${exec2LockLine}
\tat com.example.controller.OrderController.createOrder(OrderController.java:42)
\tat org.apache.tomcat.util.threads.ThreadPoolExecutor.runWorker(ThreadPoolExecutor.java:1191)
\tat java.lang.Thread.run(java.base@17.0.9/Thread.java:840)

"http-nio-8080-exec-3" #33 daemon prio=5 os_prio=0 cpu=15.10ms elapsed=118.12s tid=0x00007f8c12343000 nid=0x1a2d waiting for monitor entry  [0x00007f8c01300000]
   java.lang.Thread.State: BLOCKED (on object monitor)
\tat com.example.service.OrderService.processPayment(OrderService.java:81)
\t- waiting to lock <0x000000071234abcd> (a java.lang.Object)
\tat com.example.controller.OrderController.createOrder(OrderController.java:42)
\tat org.apache.tomcat.util.threads.ThreadPoolExecutor.runWorker(ThreadPoolExecutor.java:1191)
\tat java.lang.Thread.run(java.base@17.0.9/Thread.java:840)

"HikariPool-1 housekeeper" #22 daemon prio=5 os_prio=0 cpu=5.00ms elapsed=300.00s tid=0x00007f8c12344000 nid=0x1a2e waiting on condition  [0x00007f8c01400000]
   java.lang.Thread.State: TIMED_WAITING (parking)
\t- parking to wait for  <0x0000000711112222> (a java.util.concurrent.locks.AbstractQueuedSynchronizer$ConditionObject)
\tat java.lang.Thread.run(java.base@17.0.9/Thread.java:840)
`;
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });

  for (let i = 1; i <= COUNT; i++) {
    const ts = new Date().toISOString().replace('T', ' ').slice(0, 19);
    const filePath = path.join(OUT_DIR, `dump-${i}.txt`);
    fs.writeFileSync(filePath, buildDump(i, ts), 'utf8');
    console.log(`[${ts}] Wrote ${filePath}`);

    if (i < COUNT) {
      await new Promise((resolve) => setTimeout(resolve, INTERVAL_MS));
    }
  }

  console.log('Done generating 5 thread dumps.');
}

main().catch(console.error);