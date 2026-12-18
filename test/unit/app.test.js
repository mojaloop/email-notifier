/*****
 License
 --------------
 Copyright © 2020-2026 Mojaloop Foundation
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
 --------------
 ******/
'use strict'

const Test = require('tapes')(require('tape'))
const Sinon = require('sinon')
const Proxyquire = require('proxyquire')

Test('app', appTest => {
  appTest.test('run setup and stop through Util.startingProcess', test => {
    const startingProcess = Sinon.stub().resolves()
    const setupStub = { setup: Sinon.stub(), stop: Sinon.stub() }

    Proxyquire('../../app', {
      '@mojaloop/central-services-shared': { Util: { startingProcess } },
      './src/setup': setupStub
    })

    test.ok(startingProcess.calledOnceWithExactly(setupStub.setup, setupStub.stop), 'startingProcess owns setup and stop')
    test.end()
  })

  appTest.end()
})
