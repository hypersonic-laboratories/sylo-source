Pod::Spec.new do |s|
  s.name           = 'SyloClamp'
  s.version        = '0.0.0'
  s.summary        = 'A text cut to a number of lines at a word, decided inside the view layout pass.'
  s.description    = s.summary
  s.license        = 'UNLICENSED'
  s.author         = 'Sylo'
  s.homepage       = 'https://sylo.im'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.source_files = '**/*.{h,m,swift}'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
