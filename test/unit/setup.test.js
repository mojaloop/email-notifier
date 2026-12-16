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
    assert.ok(serverStub.stop.calledBefore(ConsumerStub.disconnectAll), 'server stops before the consumer')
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

  setupTest.end()
})
