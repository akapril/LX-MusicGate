import app from '../cloud/cloud-music-worker.js'
import schema from '../../cloud-schema.sql'
import {createService} from './standalone-service.mjs'

export const handler=createService({app,schema,file:'/tmp/lx-standalone.db'})
