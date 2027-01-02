import {create} from 'zustand'

export const workflowTask=create<{id?:number;owner?:number}>(()=>({}))
