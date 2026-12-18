const { EventEmitter } = require('node:events')
const Rx = require('rxjs')
const Sinon = require('sinon')
const Test = require('tapes')(require('tape'))
const Proxyquire = require('proxyquire')
const Logger = require('@mojaloop/central-services-logger')
const Config = require('../../src/lib/config')

Test('Setup test', async setupTest => {
  let sandbox,
    setupProxy,
    subStub,
    pipeStub,
    operatorsStub,
    conStub,
    ConsumerStub,
    UtilityStub,
    RxStub,
    ObservablesStub,
    createHealthCheckServerStub,
    HealthCheckConstructorStub

  const topicName = 'test-topic'
  setupTest.beforeEach(t => {
    try {
      sandbox = Sinon.createSandbox()

      conStub = {
        commitMessageSync: sandbox.stub().returns(async function () { return true }),
        consume: sandbox.stub().resolves(),
        on: sandbox.stub(),
        _status: { running: true }
      }

      subStub = {
        subscribe: sandbox.stub().returns(true)
      }

      pipeStub = {
        pipe: sandbox.stub().returns(subStub)
      }

      RxStub = {
        Observable: {
          create: sandbox.stub().returns(pipeStub)
        }
      }

      operatorsStub = {
        filter: sandbox.stub().returns(() => {}),
        switchMap: sandbox.stub().returns(() => {})
      }

      ObservablesStub = {
        actionObservable: sandbox.stub()
      }

      HealthCheckConstructorStub = sandbox.stub()
      const mockHealthCheck = class HealthCheckStubbed {
        constructor () {
          HealthCheckConstructorStub()
        }
      }

      createHealthCheckServerStub = sandbox.stub().returns()

      UtilityStub = {
        trantransformGeneralTopicName: sandbox.stub().returns(topicName)
      }

      ConsumerStub = {
        registerNotificationHandler: sandbox.stub().resolves(),
        isConsumerAutoCommitEnabled: sandbox.stub().returns(true),
        getConsumer: sandbox.stub().returns(conStub)
      }

      setupProxy = Proxyquire('../../src/setup', {
        rxjs: RxStub,
        './observables': ObservablesStub,
        '@mojaloop/central-services-health': {
          createHealthCheckServer: createHealthCheckServerStub,
          defaultHealthHandler: () => {}
        },
        '@mojaloop/central-services-shared': {
          HealthCheck: {
            HealthCheck: mockHealthCheck,
            HealthCheckEnums: {
              serviceName: {
                broker: 'broker'
              }
            }
          }
        },
        'rxjs/operators': operatorsStub,
        './lib/utility': UtilityStub,
        './lib/kafka/consumer': ConsumerStub
      })
    } catch (e) {
      console.error(e)
    }
    t.end()
  })

  setupTest.afterEach(t => {
    sandbox.restore()
    t.end()
  })

  await setupTest.test('setup should', async assert => {
    try {
      const result = await setupProxy.setup()
      assert.ok(result, 'Notifier setup finished')
      assert.ok(createHealthCheckServerStub.calledOnce, 'healthCheck initialized')
      assert.ok(createHealthCheckServerStub.withArgs(Config.get('PORT'), () => {}))
      assert.ok(HealthCheckConstructorStub.calledOnce, 'HealthCheck constructor called')

      assert.ok(RxStub.Observable.create.calledOnce, 'Observable created')
      assert.ok(operatorsStub.filter.calledOnce, 'Filter created')
      assert.end()
    } catch (e) {
      console.error(e)
      assert.end()
    }
  })

  await setupTest.test('stop should', async assert => {
    const serverStub = { stop: sandbox.stub().resolves() }
    createHealthCheckServerStub.resolves(serverStub)
    const unsubscribe = sandbox.stub()
    subStub.subscribe.returns({ unsubscribe })
    ConsumerStub.disconnectAll = sandbox.stub().resolves()

    await setupProxy.setup()
    await setupProxy.stop()
    await setupProxy.stop()

    assert.ok(unsubscribe.calledOnce, 'email pipeline unsubscribed once')
    assert.ok(serverStub.stop.calledOnce, 'health check server stopped once')
    assert.ok(serverStub.stop.calledBefore(unsubscribe), 'server stops before the email pipeline')
    assert.ok(unsubscribe.calledBefore(ConsumerStub.disconnectAll), 'email pipeline stops before the consumer')
    assert.equal(ConsumerStub.disconnectAll.callCount, 2, 'consumer disconnect is safe to repeat')
    assert.end()
  })

  await setupTest.test('stop after a failed start should', async assert => {
    ConsumerStub.registerNotificationHandler.rejects(new Error('broker down'))
    ConsumerStub.disconnectAll = sandbox.stub().resolves()

    try {
      await setupProxy.setup()
      assert.fail('setup should have rejected')
    } catch (err) {
      assert.equal(err.message, 'broker down', 'setup rejects')
    }
    await setupProxy.stop()

    assert.ok(createHealthCheckServerStub.notCalled, 'health check server never started')
    assert.ok(ConsumerStub.disconnectAll.calledOnce, 'consumer still disconnected')
    assert.end()
  })

  await setupTest.test('stop should run every step and report all failures together', async assert => {
    const serverError = new Error('server stop failed')
    const consumerError = new Error('consumer disconnect failed')
    const serverStub = { stop: sandbox.stub().rejects(serverError) }
    createHealthCheckServerStub.resolves(serverStub)
    const unsubscribe = sandbox.stub()
    subStub.subscribe.returns({ unsubscribe })
    ConsumerStub.disconnectAll = sandbox.stub().rejects(consumerError)

    await setupProxy.setup()
    try {
      await setupProxy.stop()
      assert.fail('stop should have rejected')
    } catch (err) {
      assert.ok(err instanceof AggregateError, 'rejects with an AggregateError')
      assert.equal(err.message, 'stop failed', 'with the stop failed message')
      assert.deepEqual(err.errors, [serverError, consumerError], 'carrying every step failure in order')
    }

    assert.ok(serverStub.stop.calledOnce, 'health check server stop attempted')
    assert.ok(unsubscribe.calledOnce, 'email pipeline still unsubscribed after the server failure')
    assert.ok(ConsumerStub.disconnectAll.calledOnce, 'consumer still disconnected after the server failure')

    ConsumerStub.disconnectAll = sandbox.stub().resolves()
    await setupProxy.stop()
    assert.ok(serverStub.stop.calledOnce, 'a second stop does not retry the released server')
    assert.ok(unsubscribe.calledOnce, 'a second stop does not unsubscribe again')
    assert.end()
  })

  // Subscribes the topic observable and returns the consumer 'message' listener it registered.
  const getMessageListener = async (observer) => {
    await setupProxy.setup()
    RxStub.Observable.create.firstCall.args[0](observer)
    const call = conStub.on.getCalls().find(c => c.args[0] === 'message')
    return call.args[1]
  }

  // Runs fn and collects any unhandled rejection raised while it (and the following ticks) run.
  const collectUnhandledRejections = async (fn) => {
    const rejections = []
    const onRejection = (reason) => rejections.push(reason)
    process.on('unhandledRejection', onRejection)
    try {
      await fn()
      await new Promise(resolve => setImmediate(resolve))
    } finally {
      process.removeListener('unhandledRejection', onRejection)
    }
    return rejections
  }

  await setupTest.test('message listener should pass the message on and commit it', async assert => {
    sandbox.stub(Logger, 'info')
    const loggerError = sandbox.stub(Logger, 'error')
    ConsumerStub.isConsumerAutoCommitEnabled.returns(false)
    const observer = { next: sandbox.stub() }
    const listener = await getMessageListener(observer)
    const message = { value: { from: 'Hub' }, partition: 0, offset: 7 }

    await listener(message)

    assert.ok(observer.next.calledOnceWithExactly(message), 'message passed to the email pipeline')
    assert.ok(conStub.commitMessageSync.calledOnceWithExactly(message), 'message committed')
    assert.ok(loggerError.notCalled, 'nothing logged as an error')
    assert.end()
  })

  await setupTest.test('message listener should log a failed commit and not reject', async assert => {
    sandbox.stub(Logger, 'info')
    const loggerError = sandbox.stub(Logger, 'error')
    ConsumerStub.isConsumerAutoCommitEnabled.returns(false)
    const commitError = new Error('Broker: Specified group generation id is not valid')
    conStub.commitMessageSync = sandbox.stub().throws(commitError)
    const observer = { next: sandbox.stub() }
    const listener = await getMessageListener(observer)

    const rejections = await collectUnhandledRejections(() => listener({ value: {}, partition: 1, offset: 42 }))

    assert.deepEqual(rejections, [], 'no unhandled rejection escapes')
    assert.ok(observer.next.calledOnce, 'message still passed to the email pipeline')
    assert.ok(loggerError.calledOnce, 'commit failure logged as an error')
    assert.ok(loggerError.firstCall.args[0].includes('partition 1, offset 42'), 'log names the partition and offset')
    assert.equal(loggerError.firstCall.args[1], commitError, 'log carries the commit error')
    assert.end()
  })

  await setupTest.test('message listener should log a message that arrives after its consumer was released', async assert => {
    sandbox.stub(Logger, 'info')
    const loggerError = sandbox.stub(Logger, 'error')
    const lookupError = new Error('No consumer found for topic')
    ConsumerStub.isConsumerAutoCommitEnabled.throws(lookupError)
    const listener = await getMessageListener({ next: sandbox.stub() })

    const rejections = await collectUnhandledRejections(() => listener({ value: {} }))

    assert.deepEqual(rejections, [], 'no unhandled rejection escapes')
    assert.ok(conStub.commitMessageSync.notCalled, 'nothing committed')
    assert.equal(loggerError.firstCall.args[1], lookupError, 'lookup failure logged as an error')
    assert.end()
  })

  // Loads setup with the real rxjs, so the pipeline subscribes, errors and resubscribes for real,
  // against a consumer that is a plain EventEmitter.
  const setupWithRealRx = () => {
    const consumer = new EventEmitter()
    consumer.commitMessageSync = sandbox.stub()
    ConsumerStub.getConsumer.returns(consumer)
    ConsumerStub.isConsumerAutoCommitEnabled.returns(false)
    ConsumerStub.disconnectAll = sandbox.stub().resolves()
    createHealthCheckServerStub.resolves({ stop: sandbox.stub().resolves() })
    const setupReal = Proxyquire('../../src/setup', {
      './observables': ObservablesStub,
      '@mojaloop/central-services-health': {
        createHealthCheckServer: createHealthCheckServerStub,
        defaultHealthHandler: () => {}
      },
      '@mojaloop/central-services-shared': {
        HealthCheck: { HealthCheck: class HealthCheckStubbed {} }
      },
      './lib/utility': UtilityStub,
      './lib/kafka/consumer': ConsumerStub
    })
    return { consumer, setupReal }
  }

  const hubMessage = (offset) => ({ value: { from: Config.get('HUB_PARTICIPANT').NAME }, partition: 0, offset })

  await setupTest.test('pipeline resubscription after an error should not add message listeners', async assert => {
    sandbox.stub(Logger, 'info')
    ObservablesStub.actionObservable = sandbox.stub().returns(Rx.throwError(() => new Error('SMTP down')))
    const { consumer, setupReal } = setupWithRealRx()

    await setupReal.setup()
    assert.equal(consumer.listenerCount('message'), 1, 'one message listener after setup')
    for (let offset = 1; offset <= 3; offset++) {
      consumer.emit('message', hubMessage(offset))
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(consumer.listenerCount('message'), 1, `still one message listener after pipeline error ${offset}`)
    }
    assert.equal(ObservablesStub.actionObservable.callCount, 3, 'each message processed once')
    assert.equal(consumer.commitMessageSync.callCount, 3, 'each message committed once')

    await setupReal.stop()
    assert.end()
  })

  await setupTest.test('message after the pipeline is unsubscribed should be neither passed on nor committed', async assert => {
    sandbox.stub(Logger, 'info')
    ObservablesStub.actionObservable = sandbox.stub().returns(Rx.of('sent'))
    const { consumer, setupReal } = setupWithRealRx()

    await setupReal.setup()
    consumer.emit('message', hubMessage(1))
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(ObservablesStub.actionObservable.callCount, 1, 'message before stop processed')
    assert.equal(consumer.commitMessageSync.callCount, 1, 'message before stop committed')

    await setupReal.stop()
    assert.equal(consumer.listenerCount('message'), 0, 'message listener removed by stop')
    consumer.emit('message', hubMessage(2))
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(ObservablesStub.actionObservable.callCount, 1, 'message after stop not passed on')
    assert.equal(consumer.commitMessageSync.callCount, 1, 'message after stop not committed')
    assert.end()
  })

  setupTest.end()
})
