'use strict';
/**
 * 网络信息：局域网地址、公网地址、端口占用检测。
 * 目的只有一个 —— 告诉用户"该把哪个地址发给朋友"。
 */
const os = require('os');
const net = require('net');
const https = require('https');

function lanAddresses() {
  const out = [];
  const ifaces = os.networkInterfaces();
  for (const [name, list] of Object.entries(ifaces)) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      out.push({
        name,
        address: a.address,
        // 169.254.x.x 是自动私有地址，通常说明没连上网络
        linkLocal: a.address.startsWith('169.254.'),
        // 虚拟网卡（VMware / VirtualBox / WSL / 网易UU 等）优先级更低
        virtual: /vmware|virtualbox|vbox|hyper-v|vethernet|wsl|loopback|uu|tun|tap|zerotier|tailscale/i.test(name),
      });
    }
  }
  // 真实网卡优先，链路本地地址排最后
  out.sort((a, b) => Number(a.virtual) - Number(b.virtual) || Number(a.linkLocal) - Number(b.linkLocal));
  return out;
}

function publicIp(timeoutMs = 3500) {
  return new Promise((resolve) => {
    const req = https.get('https://api.ipify.org?format=json', { timeout: timeoutMs }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => {
        try {
          resolve(JSON.parse(body).ip || null);
        } catch {
          resolve(null);
        }
      });
    });
    req.on('timeout', () => {
      req.destroy();
      resolve(null);
    });
    req.on('error', () => resolve(null));
  });
}

/** 端口是否可用。返回 { free, error } */
function portFree(port, host = '0.0.0.0') {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', (err) => {
      resolve({ free: false, error: err.code === 'EADDRINUSE' ? 'PORT_IN_USE' : err.code });
    });
    srv.once('listening', () => srv.close(() => resolve({ free: true, error: null })));
    try {
      srv.listen(port, host);
    } catch (e) {
      resolve({ free: false, error: e.code || 'ERROR' });
    }
  });
}

module.exports = { lanAddresses, publicIp, portFree };
