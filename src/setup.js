/*****
 License
 --------------
 Copyright © 2020-2025 Mojaloop Foundation
 The Mojaloop files are made available by the Mojaloop Foundation under the Apache License, Version 2.0 (the "License") and you may not use these files except in compliance with the License. You may obtain a copy of the License at

 http://www.apache.org/licenses/LICENSE-2.0

 Unless required by applicable law or agreed to in writing, the Mojaloop files are distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied. See the License for the specific language governing permissions and limitations under the License.

 Contributors
 --------------
 This is the official list of the Mojaloop project contributors for this file.
 Names of the original copyright holders (individuals or organizations)
 should be listed with a '*' in the first column. People who have
 contributed from an organization can be listed under the organization
 that actually holds the copyright for their contributions (see the
 Mojaloop Foundation for an example). Those individuals should have
 their names indented and be marked with a '-'. Email address can be added
 optionally within square brackets <email>.

 * Mojaloop Foundation
 - Name Surname <name.surname@mojaloop.io>
 * Valentin Genev <valentin.genev@modusbox.com>
 * Deon Botha <deon.botha@modusbox.com>
 --------------
 ******/

'use strict'

/**
 * @module src/setup
 */

const Rx = require('rxjs')
const { filter, flatMap, catchError } = require('rxjs/operators')
const Logger = require('@mojaloop/central-services-logger')
const HealthCheck = require('@mojaloop/central-services-shared').HealthCheck.HealthCheck
const { createHealthCheckServer, defaultHealthHandler } = require('@mojaloop/central-services-health')

const Consumer = require('./lib/kafka/consumer')
const Utility = require('./lib/utility')
const { getSubServiceHealthBroker, getSubServiceHealthSMTP } = require('./lib/healthCheck/subServiceHealth')
const packageJson = require('../package.json')
const Observables = require('./observables')
const Config = require('./lib/config')

const SERVER_STOP_TIMEOUT_MS = 5000

let healthCheckServer = null
let emailSubscription = null

/**
 * @function setup
 *
 * @description Connects the notification consumer, starts the health check server and subscribes
 *   the email pipeline to the notification topic. Run it through Util.startingProcess, which calls
 *   stop() on SIGINT/SIGTERM, a crash or a failed start.
 *
 * @returns {Promise<true>}
 */
const setup = async () => {
  const hubName = Config.get('HUB_PARTICIPANT').NAME
  await Consumer.registerNotificationHandler()
  const topicName = Utility.transformGeneralTopicName(Utility.ENUMS.NOTIFICATION, Utility.ENUMS.EVENT)
  const consumer = Consumer.getConsumer(topicName)

  const healthCheck = new HealthCheck(packageJson, [
    getSubServiceHealthBroker,
    getSubServiceHealthSMTP
  ])
  healthCheckServer = await createHealthCheckServer(Config.get('PORT'), defaultHealthHandler(healthCheck))

  const topicObservable = Rx.Observable.create((observer) => {
    // Nothing awaits this listener, so an error here (e.g. commitMessageSync failing during a
    // rebalance) would be an unhandled rejection, which ends the process under logger 12 and
    // Util.startingProcess. Log it and keep consuming instead.
    const listener = async (data) => {
      try {
        Logger.info(`Central-Event-Processor :: Topic ${topicName} :: Payload: \n${JSON.stringify(data.value, null, 2)}`)
        observer.next(data)
        if (!Consumer.isConsumerAutoCommitEnabled(topicName)) {
          consumer.commitMessageSync(data)
        }
      } catch (err) {
        Logger.error(`Email Notifier: failed to handle or commit message on ${topicName} (partition ${data?.partition}, offset ${data?.offset})`, err)
      }
    }
    consumer.on('message', listener)
    // Remove the listener when this subscription ends: catchError resubscribes after every
    // pipeline error, and stop() unsubscribes before the consumer disconnects. A listener left
    // behind would handle each message once more per resubscription, and after stop() would
    // commit messages that nothing processes.
    return () => consumer.removeListener('message', listener)
  })

  const fltr = filter(data => data.value.from === hubName)
  const flatM = flatMap(Observables.actionObservable)

  const emailNotification = topicObservable.pipe(fltr, flatM, catchError(() => {
    return Rx.onErrorResumeNext(emailNotification)
  }))

  emailSubscription = emailNotification.subscribe(result => {
    Logger.info(result)
  })
  return true
}

/**
 * @function stop
 *
 * @description Releases what setup() opened: the health check server first, then the email
 *   pipeline subscription, then the Kafka consumer. Every step runs even if an earlier one fails;
 *   the failures are thrown together at the end as an AggregateError. Safe to call more than once
 *   and after a partial start.
 *
 * @returns {Promise<void>}
 * @throws {AggregateError} - if any step failed
 */
const stop = async () => {
  const steps = [
    async () => {
      const server = healthCheckServer
      healthCheckServer = null
      await server?.stop({ timeout: SERVER_STOP_TIMEOUT_MS })
    },
    () => {
      const subscription = emailSubscription
      emailSubscription = null
      subscription?.unsubscribe()
    },
    () => Consumer.disconnectAll()
  ]
  const failures = []
  for (const step of steps) {
    try {
      await step()
    } catch (err) {
      failures.push(err)
    }
  }
  if (failures.length) throw new AggregateError(failures, 'stop failed')
}

module.exports = {
  setup,
  stop
}
