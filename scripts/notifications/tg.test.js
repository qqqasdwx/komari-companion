"use strict";

var assert = require("assert");
var fs = require("fs");
var path = require("path");
var vm = require("vm");

var SCRIPT_PATH = path.join(__dirname, "tg.js");
var SCRIPT_SOURCE = fs.readFileSync(SCRIPT_PATH, "utf8");

function createRuntime(outcomes) {
  var sent = [];
  var errors = [];
  var queue = (outcomes || []).slice(0);

  function FakeXMLHttpRequest() {
    this.status = 0;
    this.statusText = "";
    this.responseText = "";
  }

  FakeXMLHttpRequest.prototype.open = function (method, url, async) {
    this.method = method;
    this.url = url;
    this.async = async;
  };

  FakeXMLHttpRequest.prototype.setRequestHeader = function () {};

  FakeXMLHttpRequest.prototype.send = function (body) {
    var outcome = queue.length > 0 ? queue.shift() : true;
    sent.push({
      method: this.method,
      url: this.url,
      async: this.async,
      body: JSON.parse(body)
    });

    if (outcome instanceof Error) throw outcome;
    if (outcome === false) {
      this.status = 500;
      this.statusText = "Internal Server Error";
      this.responseText = JSON.stringify({ ok: false, description: "mock failure" });
      return;
    }

    this.status = 200;
    this.statusText = "OK";
    this.responseText = JSON.stringify({ ok: true });
  };

  var context = {
    XMLHttpRequest: FakeXMLHttpRequest,
    console: {
      log: function () {},
      error: function (message) { errors.push(String(message)); }
    }
  };
  vm.createContext(context);
  vm.runInContext(SCRIPT_SOURCE, context, { filename: SCRIPT_PATH });

  return { context: context, sent: sent, errors: errors };
}

function configure(context) {
  context.CONFIG.TOKEN = "123456789:test_token-value";
  context.CONFIG.CHAT_ID = "-1001234567890";
  context.CONFIG.BASE_URL = "https://status.example.test/";
}

function testConfigurationValidation() {
  var runtime = createRuntime();

  assert.strictEqual(runtime.context.sendMessage("test", "title"), false);
  assert.strictEqual(runtime.sent.length, 0);
  assert.match(runtime.errors[0], /TOKEN is not configured/);

  runtime.context.CONFIG.TOKEN = "xxx";
  assert.strictEqual(runtime.context.sendMessage("test", "title"), false);
  assert.strictEqual(runtime.sent.length, 0);

  runtime.context.CONFIG.TOKEN = "not-a-token";
  assert.strictEqual(runtime.context.sendMessage("test", "title"), false);
  assert.match(runtime.errors[runtime.errors.length - 1], /TOKEN has an invalid format/);
}

function testMasking() {
  var runtime = createRuntime();
  var context = runtime.context;

  assert.strictEqual(context.maskIP("192.0.2.123"), "192.0.*.*");
  assert.strictEqual(context.maskIP("999.0.2.1"), "***");
  assert.strictEqual(context.maskIP("2001:db8:abcd:12::1"), "2001:db8:abcd:*");
  assert.strictEqual(context.maskIP("2001:db8::dead:beef"), "2001:db8:*");
  assert.strictEqual(context.maskIP("::1"), "***");
  assert.strictEqual(context.maskIP("bad::ip"), "***");
  assert.strictEqual(
    context.maskLoginMessage("password: 2001:db8::1 (Example)\nBrowser"),
    "password: [masked] (Example)\nBrowser"
  );
}

function testStructuredEvent() {
  var runtime = createRuntime();
  var context = runtime.context;
  configure(context);

  assert.strictEqual(context.sendEvent({
    event: "Online",
    emoji: "ignored",
    time: "2026-07-17T00:00:00Z",
    message: "load < 10 & stable",
    clients: [{
      uuid: "node/id",
      name: "node <a>",
      region: "HK",
      ipv4: "192.0.2.123",
      updated_at: "2020-01-01T00:00:00Z"
    }]
  }), true);

  assert.strictEqual(runtime.sent.length, 1);
  assert.strictEqual(runtime.sent[0].async, false);
  assert.strictEqual(
    runtime.sent[0].body.reply_markup.inline_keyboard[0][0].url,
    "https://status.example.test/instance/node%2Fid"
  );
  assert.match(runtime.sent[0].body.text, /node &lt;a&gt;/);
  assert.match(runtime.sent[0].body.text, /IP: <code>192\.0\.\*\.\*<\/code>/);
  assert.match(runtime.sent[0].body.text, /Recovered: <code>2026\/07\/17 08:00:00 CST<\/code>/);
  assert.doesNotMatch(runtime.sent[0].body.text, /2020\/01\/01/);
  assert.match(runtime.sent[0].body.text, /load &lt; 10 &amp; stable/);

  context.CONFIG.DASHBOARD_NODE_PATH = "/server/";
  assert.strictEqual(
    context.getDashboardUrl({ uuid: "another-node" }),
    "https://status.example.test/server/another-node"
  );
}

function testLoginAndUnknownEventEscaping() {
  var runtime = createRuntime();
  var context = runtime.context;
  configure(context);

  assert.strictEqual(context.sendEvent({
    event: "Login",
    time: "2026-07-17T00:00:00Z",
    message: "password: 203.0.113.42 (Example)\nBrowser",
    clients: []
  }), true);
  assert.match(runtime.sent[0].body.text, /password: \[masked\] \(Example\)/);
  assert.doesNotMatch(runtime.sent[0].body.text, /203\.0\.113\.42/);

  assert.strictEqual(context.sendEvent({
    event: "Custom <event>",
    emoji: "<i>x</i>",
    time: "2026-07-17T00:00:00Z",
    clients: []
  }), true);
  assert.match(runtime.sent[1].body.text, /&lt;i&gt;x&lt;\/i&gt;/);
  assert.match(runtime.sent[1].body.text, /Custom &lt;event&gt;/);
}

function testChunkResume() {
  var runtime = createRuntime([true, false, true]);
  var context = runtime.context;
  var messages;
  configure(context);

  messages = vm.runInContext("[" +
    "{html: 'first', buttons: []}," +
    "{html: 'second', buttons: []}" +
    "]", context);

  assert.strictEqual(context.sendAll(messages), false);
  assert.strictEqual(runtime.sent.length, 2);
  assert.strictEqual(runtime.sent[0].body.text, "first");
  assert.strictEqual(runtime.sent[1].body.text, "second");

  assert.strictEqual(context.sendAll(messages), true);
  assert.strictEqual(runtime.sent.length, 3);
  assert.strictEqual(runtime.sent[2].body.text, "second");
}

testConfigurationValidation();
testMasking();
testStructuredEvent();
testLoginAndUnknownEventEscaping();
testChunkResume();

console.log("tg.js tests passed");
