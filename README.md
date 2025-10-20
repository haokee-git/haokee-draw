# 洛谷绘版绘画程序 (C++ CLI版本)

这是一个用C++编写的洛谷绘版自动绘画程序，具有现代化的CLI界面，支持自定义图片、AccessKey和UID。

## 功能特性

- 🎨 **自动绘画**: 将200x200像素的图片通过3x5平铺方式绘制到1000x600的绘版上
- 🖼️ **图片选择**: 内置文件浏览器，支持PNG、JPG、JPEG格式图片
- 🔑 **灵活认证**: 支持从文件读取或直接输入AccessKey
- 👤 **自定义UID**: 支持自定义用户ID
- 🔄 **智能重连**: WebSocket断连时自动重连（最多10次，间隔1秒）
- 📊 **实时进度**: 显示绘画进度和统计信息
- 🎯 **高效绘制**: 多行同时绘制策略，256个包粘包发送，每秒120包

## 系统要求

- Windows 10/11
- Visual Studio 2022 (或兼容的C++17编译器)
- CMake 3.16+
- vcpkg (用于依赖管理)

## 依赖项

- FTXUI (CLI界面框架)
- libcurl (HTTP请求)
- OpenSSL (HTTPS支持)
- websocketpp (WebSocket客户端)
- nlohmann/json (JSON处理)
- stb_image (图片加载)

## 安装依赖

使用vcpkg安装依赖项：

```bash
vcpkg install ftxui curl[openssl] websocketpp nlohmann-json stb
```

## 构建项目

1. 克隆或下载项目到本地
2. 运行构建脚本：
   ```cmd
   build.bat
   ```
3. 或手动构建：
   ```cmd
   mkdir build
   cd build
   cmake .. -G "Visual Studio 17 2022" -A x64
   cmake --build . --config Release
   ```

## 使用方法

1. **准备图片**: 准备一张200x200像素的PNG/JPG图片
2. **准备AccessKey**: 
   - 方式1: 将AccessKey保存到文本文件中
   - 方式2: 直接在程序中输入
3. **运行程序**: 
   ```cmd
   build\Release\haokee-draw.exe
   ```
4. **配置参数**:
   - 输入UID (例如: 661980)
   - 选择AccessKey输入方式
   - 选择图片文件
5. **开始绘画**: 点击"开始绘画"按钮

## 绘画逻辑

程序采用以下绘画策略：

1. **图片平铺**: 将200x200的图片复制成3x5网格，覆盖整个1000x600绘版
2. **分组绘制**: 每5行为一组，多组同时绘制
3. **数据打包**: 256个绘画操作打包成一个数据包
4. **速率控制**: 每秒发送120个数据包
5. **循环绘制**: 完成整个绘版后重新开始，持续循环

## 错误处理

- **WebSocket断连**: 自动重连最多10次，间隔1秒
- **重连失败**: 重启整个绘画程序
- **网络错误**: 显示错误信息并自动重试
- **配置错误**: 提示用户检查配置

## 项目结构

```
haokee-draw/
├── CMakeLists.txt          # CMake配置文件
├── build.bat              # Windows构建脚本
├── README.md              # 项目说明
├── include/               # 头文件目录
│   ├── paintboard_client.h
│   ├── ui_manager.h
│   ├── websocket_client.h
│   ├── http_client.h
│   └── image_processor.h
└── src/                   # 源文件目录
    ├── main.cpp
    ├── paintboard_client.cpp
    ├── ui_manager.cpp
    ├── websocket_client.cpp
    ├── http_client.cpp
    └── image_processor.cpp
```

## 注意事项

1. 确保图片尺寸为200x200像素
2. AccessKey需要有效且具有绘版权限
3. 网络连接稳定，避免频繁断连
4. 遵守洛谷绘版使用规则

## 故障排除

### 编译错误
- 检查Visual Studio 2022是否正确安装
- 确认vcpkg依赖项已正确安装
- 检查CMake版本是否满足要求

### 运行错误
- 检查网络连接
- 验证AccessKey是否有效
- 确认图片格式和尺寸正确

### 连接问题
- 检查防火墙设置
- 确认代理配置
- 验证洛谷服务器状态

## 许可证

本项目仅供学习和研究使用，请遵守洛谷平台的使用条款。