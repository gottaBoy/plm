### **安装说明**
####  前提条件

- CPU >= 4 核
- RAM >= 16 GB
- Disk >= 50 GB
- Docker >= 24.0.0 & Docker Compose >= v2.26.1
> 如果你并没有在本机安装 Docker（Windows、Mac，或者 Linux）, 可以参考文档 [Install Docker Engine](https://docs.docker.com/engine/install/) 自行安装。

> [!CAUTION]
> 新安装脚本使用docker volumes 管理持久化卷，之前青云镜像用相对路径做卷的用户谨慎升级！！具体可参见[旧版升级说明](#问题3旧版青云镜像安装环境想升级)


#### 启动PLM服务
1. 克隆仓库：

```bash
$ git clone https://gitee.com/ibizlab/plm.git
```

3. 进入 **compose** 文件夹，利用提前编译好的 Docker 镜像启动服务器：

> [!CAUTION]
> 请注意，目前官方提供的所有 Docker 镜像均基于 x86 架构构建，并不提供基于 ARM64 的 Docker 镜像。
> 2025.04.11 目前官方已经提供基于 ARM64 的 Docker 镜像。

```bash
$ cd plm/deploy/compose
$ docker compose -f docker-compose.yml --env-file .env up -d

# ARM64架构启动:
# docker-compose -f docker-compose-arm64.yml --env-file=.env up -d

# 开发模式：通过 local.env 注入本地配置，包含 Modeling IDE 和 code-server：
# docker compose -f docker-compose-dev.yml --env-file .dev --env-file local.env up -d
```

开发栈和 `docker-compose-plm-local.yml` 覆盖层的数据库连接、账号及客户端凭据
来自私有环境文件。变量清单见 `local.env.example`；实际值放在 Git 忽略的
`local.env` 中（权限 `0600`），并在 `.dev` 后传给 Compose。未配置的值仅允许
渲染静态配置，不是可用的部署默认值。不要公开含真实环境值的 `docker compose config`
输出，也不要把私有参数写回 `.dev` 或 Compose 文件。

`deploysystem-ibizplm` 和 `deploysystem-ibizservicerunner` 的 Nacos 种子包含
`AIBIZ_LOCAL_SECRET_REQUIRED` 标记。发布前须在权限受限的本地种子目录中提供实际
客户端配置，并通过 `AIBIZ_NACOS_CONFIG_DIR` 指向该目录。发布脚本拒绝含标记的
种子；切勿用默认种子覆盖共享 Nacos。

开发模式的 `docker-compose-dev.yml` 已默认使用本地 `aibiz/modelingweb:local`
镜像，并将 `modelingweb/app/dist` 以只读方式覆盖到容器 `/dist`。首次启动或
修改 `Dockerfile.modelingweb` 后使用 `--build`：

```bash
$ docker compose -f docker-compose-dev.yml --env-file .dev \
    --profile modeling up -d --build modeling-plugins modelingweb
```

数据库补充迁移在容器健康启动后执行一次。脚本会按文件名顺序执行
`migrations/` 下全部 SQL，并且可以重复执行：

```bash
$ cd plm/deploy/compose
$ ./migrate.sh
```

`006_modeling_local_jdbc.sql` 只修复原始本地 Docker 模型库实例的精确旧连接
URL，追加 `useSSL=false`。该预置 MySQL 5.7 实例仅提供 TLSv1/1.1，JDK 17
禁用这些旧协议；此迁移不修改 JVM 安全策略。实例标识、数据库类型、库名和
完整旧 URL 必须同时匹配。自定义参数、显式 TLS 参数、大小写或尾随空格
不同的 URL 均保持不变，重复执行不再更新。

这一策略以 Compose 内的 `mysql` 是本机预置容器为前提；若同名主机被
代理或 DNS 指向远程数据库，不应沿用该预置实例和旧 URL。远程实例应明确
配置可验证的 TLS 连接。`modelingservice/sql/init.sql` 是一次性初始化数据，
不是可重复迁移，不要重跑该文件。

修复后运行真实 MySQL 回归：

```bash
$ cd "$WORKSPACE_ROOT"
$ node --test scripts/tests/modeling-local-jdbc.test.mjs
$ npm run test:modeling-local-jdbc --prefix scripts
```

真实测试在临时表中验证迁移边界与幂等性，然后只读检查实际预置实例；不会
写入持久业务数据。报告记录迁移 SHA-256，保存在
`.artifacts/local-model-jdbc/<run-id>/report.json`。数据库连接通过并不证明
权限隔离、原生编辑器或完整源码本地化验收通过。

本地修改 `modelingweb/app` 后，先构建前端；需要将宿主机最新 `dist` 覆盖进
正在运行的容器时，再使用可选的 local dist overlay：

```bash
$ cd "$WORKSPACE_ROOT/modelingweb/app"
$ pnpm build
$ cd "$WORKSPACE_ROOT"
$ AIBIZ_USE_LOCAL_WEB_DIST=true "$WORKSPACE_ROOT/scripts/restart-modeling-stack.sh"
```

该脚本重建 `ibiz-ebsx-allinone`、`modeling-plugins` 和 `modelingweb`，确保 `emqx`、
`task` 已启动（配置发生变化时 Compose 可能重建），
并等待 allinone 健康后再继续；不会删除或重建已有的 `plmservice`、
Gateway、UAA、建模后端容器。`task_data` 和 `modeling_plugins_data`
数据卷会保留。

正式本地镜像不可用时，使用显式 remote overlay 回滚到原来的预构建
`ibiz-cloud-web-runner`。该 overlay 会清除本地 build 和 tmpfs 配置，不会改变
基础 Compose 文件：

```bash
$ docker compose \
    -f docker-compose-dev.yml \
    -f docker-compose-modeling-remote.yml \
    --env-file .dev --env-file local.env --profile modeling up -d modelingweb
```

#### 本地源码构建 allinone 和 Gateway

`ibiz-ebsx-runtime` 和 `ibiz-ebsx-gateway` 可以从本地 Maven reactor 构建为
可复现的 ARM64 Docker 镜像。构建脚本会校验两个 Spring Boot 产物，固定 JDK 17
基础镜像 digest，并生成构建回执：

```bash
$ cd "$WORKSPACE_ROOT/ibiz-service-hub"
$ ./scripts/build-local-images.sh \
    --platform linux/arm64 \
    --tag 8.1.0.584.1-local \
    --record /tmp/backend-local-build.json
```

回执至少包含源码 SHA256、Git commit/dirty 状态、reactor/module 版本、目标架构、
Maven/JDK 请求 tag 与解析后的 digest、两个 JAR SHA256、镜像 ID 和 OCI 版本标签。
本次版本关系为 `8.1.0.584.1` -> `8.1.0.584.1-local`，目标为 `linux/arm64`；
JDK 基础镜像记录为
`eclipse-temurin@sha256:bc033b57e11b773c3043babfd664e7a5ef110805548b921cbfc3e8c67a0725d6`。

需要让源码镜像占用正式端口 `30000` 和 `30086` 时，先停止正式的
`ibiz-ebsx-allinone`、`ibiz-ebsx-gateway` 容器，再启动 target-port Compose：

```bash
$ cd plm/deploy/compose
$ docker compose --env-file source-built-target.env \
    -f docker-compose-platform-local.yml up -d --build \
    ibiz-ebsx-allinone-local ibiz-ebsx-gateway-local
$ docker compose --env-file source-built-target.env \
    -f docker-compose-platform-local.yml config --quiet
```

`source-built-target.env` 只覆盖源码镜像、JDK digest 和正式端口，不会替换
middleware 配置。若正式栈仍在运行，请使用默认的 `30100`/`30186` 端口或先处理
端口冲突。启动后执行认证与路由 smoke：

```bash
$ AIBIZ_ALLINONE_PORT=30000 AIBIZ_GATEWAY_PORT=30086 \
    ./source-platform-smoke.sh
```

脚本覆盖 allinone 根路径、登录、无 token/带 token API、Gateway 根路径及目标路由；
网络错误、404 路由错误和认证失败均会失败退出，报告写入
`.artifacts/source-platform-smoke/<timestamp>/`，不会输出密码或 token。

保留正式平台时使用已记录版本的独立本地端口配置：

```bash
$ docker compose --env-file .dev --env-file source-built-local.env \
    -f docker-compose-platform-local.yml \
    up -d --no-deps --no-build --pull never \
    ibiz-ebsx-allinone-local ibiz-ebsx-gateway-local
$ AIBIZ_ALLINONE_PORT=30100 AIBIZ_GATEWAY_PORT=30186 ./source-platform-smoke.sh
```

`source-built-local.env` 固定本地镜像、JDK digest 和 30100/30186 端口；先按
其中的 tag 构建镜像。原生 32008/32009 候选还要应用
`docker-compose-modeling-native-platform-local.yml` 才会连接本地源码后端，
并保留插件/服务模型 overlay。完整命令见回归清单第 4 节。应用 overlay
需要 `modeling` 和 `modeling-native-candidate` 两个 profile，即使使用
`--no-deps`；否则 Compose 无法解析 `modelingservice` 依赖。

当前本地化范围覆盖 Modeling Web 静态镜像、插件 sidecar 和部署 harness；真实
iBizModeling Central/ModelDesign 核心模型源码仍未找到，核心模型审计保持
fail-closed，不能用 PLM 模型替代，也不能据此宣称原生 ModelDesign 集成已完成。

如果出现容器名称冲突，先执行只读诊断：

```bash
$ "$WORKSPACE_ROOT/scripts/inspect-compose-conflicts.sh"
```

脚本识别 allinone 的实际 project 标签和 `docker-compose-platform.yml` 或
`docker-compose-dev.yml` 配置；不认识的 Compose 栈不会被自动接管。

插件静态页面由 `modeling-plugins` sidecar 提供，路径为
`/modeling-plugins/`；草稿数据保存在独立的 `modeling_plugins_data` 卷中。
`scripts/harness-baseline.sh` 会额外检查 allinone 的
`SysOperator` 字典接口，避免只验证登录成功而漏掉字典错误。服务端源码在人员集合
为空时可返回 `{"code":"SysOperator"}`；baseline 接受该精确形状，但只授予响应契约
通过，不证明机构选择、实际人员数据或数据库实时查询正确。

在获准访问本机服务且浏览器可启动的环境，可运行 23 插件双语流程：

```bash
$ cd "$WORKSPACE_ROOT/modelingweb/app"
$ PLAYWRIGHT_MODULE="$WORKSPACE_ROOT/plm-e2e/node_modules/@playwright/test" \
    pnpm smoke:plugins:deployed
```

该流程先核对客户端产物校验和，再执行真实 `32003` 页面、sidecar API、双语和视口
用例。需要指定系统 Chrome 时再设置当前平台有效的 `CHROME_PATH`；Linux、
Windows 和 Playwright Chromium 不应复用 macOS 的固定路径。2026-09-15 已部署模式报告
`.artifacts/modeling-plugins/2026-09-15T04-33-37.313Z-aa48b19c/report.json`
为 46/46 双语用例、92/92 视口通过。测试文档按本次记录的内容/版本清理，清理失败
会导致 FAIL 并保留 `cleanup.retained` 清单。此模式不重启已有 sidecar，不验证
PLM 原生模型集成；独立模式 `pnpm smoke:plugins` 才测试临时服务重启恢复。
新部署 smoke 要求目录接口声明 `conditionalDelete: "revision+sha256"`：
清理附带 `If-Match` 和 `X-Document-SHA256`，服务端持锁原子检查，避免删除
同 ID/同数字版本但内容已改变的文档。运行旧镜像时预检会失败，不会自动修改数据。

#### 回归入口

完整执行顺序见
`$WORKSPACE_ROOT/scripts/docs/FULL-LINK-REGRESSION-CHECKLIST.md`。从本目录
执行 Compose 合约检查：

```bash
$ node --test \
    tests/modeling-readiness.test.mjs \
    tests/source-platform-smoke.test.mjs
```

注意：`WORKSPACE_ROOT` 必须指向包含 `plm`、`modelingweb`、`plm-e2e`、
`scripts` 的工作区根目录；本 README 不再假定某一台机器的绝对路径。
历史 `docker-compose` 命令仅用于旧环境故障排查，新的回归入口统一使用
`docker compose` v2。`docker-compose` 二进制不存在时，这些历史命令会失效，
不应作为验收命令。

> [!TIP]
> 如果你遇到 Docker 镜像拉不下来的问题，可以在 **deploy/compose/.env** 文件内根据变量 `IMAGE_URL` 的注释提示选择青云（需登录）或者阿里云的相应镜像。
>
> - 青云镜像名：`dockerhub.qingcloud.com/ibizlab/`
> - 阿里云镜像名：`registry.cn-shanghai.aliyuncs.com/1024find/`
> 
> 如果你想修改MySQL、ZooKeeper、Redis、Nacos、EMQX服务为本地服务（开发模式不支持），可以在 **deploy/compose/.env** 文件内根据变量注释提示调整对应参数；调整MySQL服务为本地服务需要预先导入deploy/compose/init.sql。

4. 服务器启动成功后再次确认服务器状态：

```bash
$ docker logs -f plmservice
```

   _出现以下界面提示说明服务器启动成功：_

```bash
[DEBUG] n.i.central.cloud.core.ServiceHubBase    : 系统[ibizplm]已经注册
[DEBUG] n.i.central.cloud.core.ServiceHubBase    : Heap Memory Usage:
[DEBUG] n.i.central.cloud.core.ServiceHubBase    : Init: 786432000
[DEBUG] n.i.central.cloud.core.ServiceHubBase    : Used: 1489565680
[DEBUG] n.i.central.cloud.core.ServiceHubBase    : Committed: 4904714240
[DEBUG] n.i.central.cloud.core.ServiceHubBase    : Max: 11169955840
[DEBUG] n.i.central.cloud.core.ServiceHubBase    : Non-Heap Memory Usage:
[DEBUG] n.i.central.cloud.core.ServiceHubBase    : Init: 2555904
[DEBUG] n.i.central.cloud.core.ServiceHubBase    : Used: 222739928
[DEBUG] n.i.central.cloud.core.ServiceHubBase    : Committed: 231342080
[DEBUG] n.i.central.cloud.core.ServiceHubBase    : Max: -1
```

等待启动完成访问

假定本机使用localhost访问，如果跨机器访问请将localhost更换为服务器ip地址或域名：


**iBizPLM桌面端**：http://localhost:30250/ibizplm-plmweb/

**iBizPLM移动端**：http://localhost:30260/ibizplm-plmmob/

**UAA系统管理**：http://localhost:32666

使用dev开发启动的还可以访问到

**CodeServer开发调试工具**: http://localhost:8080

**ModelingIDE**：http://localhost:32003/modeldesign/#/psdevslnsys=28F7326A-7C72-4C2D-A497-A16372ABBADC/modelingindex/psdevslnsys=28F7326A-7C72-4C2D-A497-A16372ABBADC/pssystemindexview/srfnav=info/pssystemdashboardview/-


#### 数据卷
> [!CAUTION]
> 请注意，本次更新替换文件映射为Docker数据卷，升级前请做好数据备份。

- mysql_data：MySQL数据库的数据卷

- allinone_data：ibiz-ebsx-allinone服务存放文件的数据卷，例如：图片，附件等

- task_data：task服务存放文件的数据卷：发布文件、模型文件


### 常见错误
##### 问题1、资源不足

本系统部署模式走微服务和前后分离，启动需要有多个独立服务，流畅运行建议16G或以上，如果启动后看到有容器未能启动成功或者启动成功又自行退出，许多人反映是mysql和nacos服务，这种情况下基本都是资源不足。

另外虽然主机资源充足，但是Windows或MacOS上使用了DockerDesktop，docker虚拟机的资源阈值分配不够，也烦请提高分配额。

![img](../../sample/limit.png)


##### 问题2、首次部署初始化数据时中断

这种情况下，就是持久化数据文件不完整了，很难救活了，需要重置部署下，进入安装目录先停止所有服务，删除持久化目录，最后重新启动，请按照以下命令重置。
> [!CAUTION]
> 此操作会清空所有之前的持久化数据

```shell
$ cd plm/deploy/compose 
$ docker-compose -f docker-compose-qingcloud.yaml down  #清空旧版青云安装环境，如果有启动   
$ docker volume rm compose_mysql_data compose_allinone_data compose_task_data  #删除三个持久化卷
$ docker-compose down  #清空默认安装环境
$ docker-compose -f docker-compose-dev.yml down  #清空dev安装环境，如果有启动
$ docker-compose up -d    #重新启动，重新初始持久化数据
```

##### 问题3、旧版青云镜像安装环境想升级

新旧环境的持久化卷组织方式不同，请做好数据备份，进入安装目录先停止所有服务，最后重新启动，将数据库恢复到新环境中。

**需要备份的数据库表数据**

- 维护过组织机构和用户的需要备份`a_lab01_3f9ebc219`库的 SYS_DEPARTMENT、SYS_PERSON、SYS_ORGANIZATIONAL_ROLE、SYS_MEMBER、SYS_ROLE_MEMBER、OPEN_ACCESS 表数据
- 备份整个`plm`数据库的表数据

```shell
 $ cd plm/deploy/compose #进入安装主目录，视自己之前安装情况而定，如 cd plm-home
 $ docker-compose exec mysql sh -c "mkdir -p /var/lib/mysql/backup/ && mysqldump -u root -p'Mysql@2022' --databases a_lab01_3f9ebc219 --tables SYS_DEPARTMENT SYS_PERSON SYS_ORGANIZATIONAL_ROLE SYS_MEMBER SYS_ROLE_MEMBER OPEN_ACCESS --no-create-info --complete-insert > /var/lib/mysql/backup/a_lab01_tables_$(date +%F).sql && mysqldump -u root -p'Mysql@2022' --databases plm --no-create-info --complete-insert > /var/lib/mysql/backup/plm_$(date +%F).sql"
```
备份完成会在安装主目录 如：`plm/deploy/compose/` 中的mysql_data/backup持久化目录中得到两个备份文件

```shell
$ cd mysql_data/backup
$ ls -lh
```

```
总用量 55M
-rw-r--r-- 1 root root 15K 4月   6 17:04 a_lab01_tables_2025-04-06.sql
-rw-r--r-- 1 root root 55M 4月   6 17:04 plm_2025-04-06.sql
```

停止旧版服务，启动新服务


```shell
$ cd plm/deploy/compose 
$ docker-compose -f docker-compose-qingcloud.yaml down  #停止旧版青云安装环境
$ docker-compose up -d    #重新启动，重新初始持久化数据
```

将备份文件导入到新服务的数据库服务中。

##### 问题4、离线环境使用插件市场

插件市场通过公网获取，离线使用需要以下步骤，操作前备份好nacos配置信息和数据库。

- 替换plmweb镜像，如ibiz-cloud-web-runner:9.0.7.41-alpha.16.plm.250801改为ibiz-cloud-web-runner:9.0.7.41-alpha.16.plm.chart.250801，就是在默认镜像基础上plm后面加上.chart，后续发版镜像都是按照这种格式来。

  ```shell
  $ cd plm/deploy/compose 
  $ sed -i "s#ibiz-cloud-web-runner:9.0.7.41-alpha.16.plm.250801#ibiz-cloud-web-runner:9.0.7.41-alpha.16.plm.chart.250801#g" docker-compose.yml
  ```

- 访问nacos界面：http://localhost:8848 修改nacos配置deploysystem-gateway，将serviceurl改为http://plmweb/api/v4 ，projectid改为1或者任一数字然后发布。

  ![img](../../sample/nacos-deploysystem-gateway.png)

- 修改rt数据库中system表数据MARKET_URL为http://plmweb/api/v4

  ```sql
  UPDATE `a_lab01_3f9ebc219`.`system` SET `MARKET_URL` = 'http://plmweb/api/v4';
  ```

- 重启allinone、gateway、uaa、plmweb、plmservice服务

  ```shell
  $ cd plm/deploy/compose
  $ docker-compose down
  $ docker-compose up -d
  ```
