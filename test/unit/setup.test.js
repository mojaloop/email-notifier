const Sinon = require('sinon')
const Test = require('tapes')(require('tape'))
const Proxyquire = require('proxyquire')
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

  setupTest.end()
})
