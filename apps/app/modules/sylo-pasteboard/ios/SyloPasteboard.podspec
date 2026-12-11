Pod::Spec.new do |s|
  s.name           = 'SyloPasteboard'
  s.version        = '0.0.0'
  s.summary        = 'A secret on the iOS pasteboard that expires and stays on this phone.'
  s.description    = s.summary
  s.license        = 'UNLICENSED'
  s.author         = 'Sylo'
  s.homepage       = 'https://sylo.im'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.frameworks = 'UIKit', 'UniformTypeIdentifiers'

  s.source_files = '**/*.{h,m,swift}'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
