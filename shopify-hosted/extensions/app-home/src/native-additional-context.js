import {createContext} from 'preact';

export const NativeAdditionalContext=(typeof STORECLONE_SINGLE_PAGE==='undefined'||STORECLONE_SINGLE_PAGE)&&createContext(null);
